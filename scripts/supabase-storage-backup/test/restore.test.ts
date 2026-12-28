import { test } from "node:test";
import assert from "node:assert/strict";
import { runBackup } from "../lib/backup.ts";
import { runRestore } from "../lib/restore.ts";
import type { BackupConfig, RestoreConfig } from "../lib/config.ts";
import { DEFAULT_MAX_OBJECT_BYTES } from "../lib/config.ts";
import { S3Client } from "../lib/s3.ts";
import { SupabaseStorageClient } from "../lib/supabase.ts";
import {
  FIXED_NOW,
  LOGO_PNG,
  Q4_PDF,
  TEAM_PHOTO,
  TEST_S3_SETTINGS,
  TEST_SERVICE_KEY,
  TEST_SUPABASE_URL,
  createFakeS3,
  createFakeSupabase,
  createMockFetch,
  sourceFixture,
  type FakeS3,
  type FakeSupabase,
} from "./helpers.ts";

const PREFIX = TEST_S3_SETTINGS.prefix;
const PASSPHRASE = "correct horse battery staple";

function baseBackupConfig(overrides: Partial<BackupConfig> = {}): BackupConfig {
  return {
    supabaseUrl: TEST_SUPABASE_URL,
    serviceRoleKey: TEST_SERVICE_KEY,
    s3: { ...TEST_S3_SETTINGS },
    allowUnencrypted: true,
    applyRetention: false,
    dryRun: false,
    maxObjectBytes: DEFAULT_MAX_OBJECT_BYTES,
    ...overrides,
  };
}

function baseRestoreConfig(overrides: Partial<RestoreConfig> = {}): RestoreConfig {
  return {
    supabaseUrl: TEST_SUPABASE_URL,
    serviceRoleKey: TEST_SERVICE_KEY,
    s3: { ...TEST_S3_SETTINGS },
    apply: false,
    overwrite: false,
    createMissingBuckets: false,
    maxObjectBytes: DEFAULT_MAX_OBJECT_BYTES,
    ...overrides,
  };
}

function clientsFor(source: FakeSupabase, dest: FakeS3) {
  const supabaseMock = createMockFetch(source.handler);
  const s3Mock = createMockFetch(dest.handler);
  return {
    supabase: new SupabaseStorageClient(
      { url: TEST_SUPABASE_URL, serviceRoleKey: TEST_SERVICE_KEY },
      supabaseMock.fetchImpl,
    ),
    s3: new S3Client(TEST_S3_SETTINGS, s3Mock.fetchImpl),
    supabaseMock,
    s3Mock,
  };
}

const silent = () => {};

/** Run a backup of the standard source fixture into `dest` at a fixed time. */
async function seedBackup(
  dest: FakeS3,
  options: { now?: Date; passphrase?: string; source?: FakeSupabase } = {},
): Promise<string> {
  const source = options.source ?? sourceFixture();
  const { supabase, s3 } = clientsFor(source, dest);
  const result = await runBackup(
    baseBackupConfig(
      options.passphrase ? { encryptionPassphrase: options.passphrase, allowUnencrypted: false } : {},
    ),
    { supabase, s3, now: () => options.now ?? FIXED_NOW, log: silent },
  );
  return result.backupId;
}

/** A fresh destination project with the same buckets but no objects. */
function emptyTarget() {
  return createFakeSupabase({
    buckets: [
      { id: "portfolio-media", public: true },
      { id: "survey-deliverables", public: false },
    ],
  });
}

test("dry-run restore (the default) changes nothing and downloads no payload bodies", async () => {
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket);
  const backupId = await seedBackup(dest);
  const target = emptyTarget();
  const { supabase, s3, supabaseMock, s3Mock } = clientsFor(target, dest);

  const result = await runRestore(baseRestoreConfig(), { supabase, s3, log: silent });

  assert.equal(result.backupId, backupId);
  assert.equal(result.dryRun, true);
  assert.equal(result.plan.length, 3);
  assert.ok(result.plan.every((p) => p.action === "upload"));
  assert.equal(result.skipped, 0, "dry-run skipped counts only skip-existing entries");
  assert.equal(target.objects.size, 0, "dry-run must not write anything");
  // Object writes are POSTs to /storage/v1/object/<bucket>/<key>; the list
  // endpoint (/storage/v1/object/list/<bucket>) must not be counted.
  const objectWrites = supabaseMock.requests.filter(
    (r) =>
      r.method === "POST" &&
      r.url.includes("/storage/v1/object/") &&
      !r.url.includes("/object/list/"),
  );
  assert.equal(objectWrites.length, 0);
  // Only the manifest body was downloaded, never object payloads.
  const payloadDownloads = s3Mock.requests.filter(
    (r) => r.method === "GET" && r.url.includes("/objects/"),
  );
  assert.equal(payloadDownloads.length, 0, "dry-run must not download payload bodies");
});

test("apply restores every object byte-identical, with content types", async () => {
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket);
  await seedBackup(dest);
  const target = emptyTarget();
  const { supabase, s3 } = clientsFor(target, dest);

  const result = await runRestore(baseRestoreConfig({ apply: true }), { supabase, s3, log: silent });

  assert.equal(result.dryRun, false);
  assert.equal(result.uploaded, 3);
  assert.equal(result.skipped, 0);
  assert.deepEqual(target.objects.get("portfolio-media/logo.png"), LOGO_PNG);
  assert.deepEqual(target.objects.get("portfolio-media/photos/team photo.jpg"), TEAM_PHOTO);
  assert.deepEqual(target.objects.get("survey-deliverables/reports/q4.pdf"), Q4_PDF);
  assert.equal(target.contentTypes.get("portfolio-media/logo.png"), "image/png");
  assert.equal(target.contentTypes.get("survey-deliverables/reports/q4.pdf"), "application/pdf");
});

test("preflight verifies ALL payloads before the first destination write", async () => {
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket);
  const backupId = await seedBackup(dest);
  // Corrupt the SECOND object in plan order (portfolio-media/photos/team photo.jpg).
  dest.store.set(
    `${PREFIX}/${backupId}/objects/portfolio-media/photos/team photo.jpg`,
    Buffer.from("tampered-bytes"),
  );
  const target = emptyTarget();
  const { supabase, s3, supabaseMock } = clientsFor(target, dest);

  await assert.rejects(
    () => runRestore(baseRestoreConfig({ apply: true }), { supabase, s3, log: silent }),
    { message: /verification failed for portfolio-media\/photos\/team photo\.jpg/ },
  );
  // Not even the first (valid) object may have been written.
  assert.equal(target.objects.size, 0, "preflight failure must leave the destination untouched");
  const objectWrites = supabaseMock.requests.filter(
    (r) =>
      r.method === "POST" &&
      r.url.includes("/storage/v1/object/") &&
      !r.url.includes("/object/list/"),
  );
  assert.equal(objectWrites.length, 0);
});

test("missing buckets are created only after preflight succeeds", async () => {
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket);
  const backupId = await seedBackup(dest);
  // Target is missing the survey-deliverables bucket; corrupt that bucket's payload.
  dest.store.set(
    `${PREFIX}/${backupId}/objects/survey-deliverables/reports/q4.pdf`,
    Buffer.from("tampered"),
  );
  const target = createFakeSupabase({ buckets: [{ id: "portfolio-media", public: true }] });
  const { supabase, s3 } = clientsFor(target, dest);

  await assert.rejects(
    () =>
      runRestore(baseRestoreConfig({ apply: true, createMissingBuckets: true }), {
        supabase,
        s3,
        log: silent,
      }),
    { message: /verification failed/ },
  );
  assert.equal(
    target.buckets.has("survey-deliverables"),
    false,
    "bucket must not be created when preflight fails",
  );
  assert.equal(target.objects.size, 0);
});

test("existing objects are skipped without --overwrite, even when content differs", async () => {
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket);
  await seedBackup(dest);
  const target = emptyTarget();
  target.objects.set("portfolio-media/logo.png", Buffer.from("locally-modified"));
  const { supabase, s3 } = clientsFor(target, dest);

  const result = await runRestore(baseRestoreConfig({ apply: true }), { supabase, s3, log: silent });

  assert.equal(result.skipped, 1);
  assert.equal(result.uploaded, 2);
  assert.deepEqual(
    target.objects.get("portfolio-media/logo.png"),
    Buffer.from("locally-modified"),
    "existing content must be left untouched without --overwrite",
  );
  assert.deepEqual(target.objects.get("portfolio-media/photos/team photo.jpg"), TEAM_PHOTO);
});

test("--overwrite replaces existing objects and sends x-upsert only for them", async () => {
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket);
  await seedBackup(dest);
  const target = emptyTarget();
  target.objects.set("portfolio-media/logo.png", Buffer.from("locally-modified"));
  const { supabase, s3, supabaseMock } = clientsFor(target, dest);

  const result = await runRestore(
    baseRestoreConfig({ apply: true, overwrite: true }),
    { supabase, s3, log: silent },
  );

  assert.equal(result.uploaded, 3);
  assert.deepEqual(target.objects.get("portfolio-media/logo.png"), LOGO_PNG);
  const writes = supabaseMock.requests.filter(
    (r) => r.method === "POST" && r.url.includes("/storage/v1/object/"),
  );
  const logoWrite = writes.find((r) => r.url.includes("logo.png"))!;
  assert.equal(logoWrite.headers["x-upsert"], "true");
  const photoWrite = writes.find((r) => r.url.includes("team%20photo.jpg"))!;
  assert.equal(photoWrite.headers["x-upsert"], "false");
});

test("encrypted backups restore with the passphrase and refuse without it", async () => {
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket);
  await seedBackup(dest, { passphrase: PASSPHRASE });

  // Without the passphrase: refused before anything else happens.
  const target1 = emptyTarget();
  const c1 = clientsFor(target1, dest);
  await assert.rejects(
    () => runRestore(baseRestoreConfig({ apply: true }), { ...c1, log: silent }),
    { message: /BACKUP_ENCRYPTION_PASSPHRASE/ },
  );
  assert.equal(target1.objects.size, 0);

  // With the passphrase: byte-identical restore.
  const target2 = emptyTarget();
  const c2 = clientsFor(target2, dest);
  const result = await runRestore(
    baseRestoreConfig({ apply: true, encryptionPassphrase: PASSPHRASE }),
    { ...c2, log: silent },
  );
  assert.equal(result.uploaded, 3);
  assert.deepEqual(target2.objects.get("portfolio-media/logo.png"), LOGO_PNG);
  assert.deepEqual(target2.objects.get("survey-deliverables/reports/q4.pdf"), Q4_PDF);
});

test("wrong passphrase fails during preflight with zero destination writes", async () => {
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket);
  await seedBackup(dest, { passphrase: PASSPHRASE });
  const target = emptyTarget();
  const { supabase, s3, supabaseMock } = clientsFor(target, dest);

  await assert.rejects(
    () =>
      runRestore(baseRestoreConfig({ apply: true, encryptionPassphrase: "wrong" }), {
        supabase,
        s3,
        log: silent,
      }),
    { message: /BACKUP_ENCRYPTION_PASSPHRASE|authenticate/i },
  );
  assert.equal(target.objects.size, 0);
  const objectWrites = supabaseMock.requests.filter(
    (r) =>
      r.method === "POST" &&
      r.url.includes("/storage/v1/object/") &&
      !r.url.includes("/object/list/"),
  );
  assert.equal(objectWrites.length, 0);
});

test("missing destination bucket: refused without the flag, created with it", async () => {
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket);
  await seedBackup(dest);
  const target = createFakeSupabase({ buckets: [{ id: "portfolio-media", public: true }] });

  // Dry-run reports the bucket-missing entries.
  const c1 = clientsFor(target, dest);
  const dryRun = await runRestore(baseRestoreConfig(), { ...c1, log: silent });
  assert.equal(dryRun.dryRun, true);
  assert.equal(dryRun.plan.filter((p) => p.action === "bucket-missing").length, 1);

  // Apply without the flag refuses.
  const c2 = clientsFor(target, dest);
  await assert.rejects(
    () => runRestore(baseRestoreConfig({ apply: true }), { ...c2, log: silent }),
    { message: /missing bucket\(s\) survey-deliverables/ },
  );

  // Apply with the flag creates the bucket with the manifest's public flag.
  const c3 = clientsFor(target, dest);
  const result = await runRestore(
    baseRestoreConfig({ apply: true, createMissingBuckets: true }),
    { ...c3, log: silent },
  );
  assert.deepEqual(result.createdBuckets, ["survey-deliverables"]);
  assert.deepEqual(target.buckets.get("survey-deliverables"), {
    id: "survey-deliverables",
    public: false,
  });
  assert.deepEqual(target.objects.get("survey-deliverables/reports/q4.pdf"), Q4_PDF);
});

test("latest backup resolves by default; --backup selects a specific one", async () => {
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket);
  const firstId = await seedBackup(dest, { now: new Date("2025-12-28T01:59:00.000Z") });
  // Second backup with different content for logo.png.
  const changedSource = sourceFixture();
  changedSource.objects.set("portfolio-media/logo.png", Buffer.from("version-two"));
  const secondId = await seedBackup(dest, {
    now: new Date("2025-12-29T01:59:00.000Z"),
    source: changedSource,
  });
  assert.notEqual(firstId, secondId);

  // Default: newest backup wins.
  const target1 = emptyTarget();
  const c1 = clientsFor(target1, dest);
  const latest = await runRestore(baseRestoreConfig({ apply: true }), { ...c1, log: silent });
  assert.equal(latest.backupId, secondId);
  assert.deepEqual(target1.objects.get("portfolio-media/logo.png"), Buffer.from("version-two"));

  // Explicit: the older backup.
  const target2 = emptyTarget();
  const c2 = clientsFor(target2, dest);
  const older = await runRestore(baseRestoreConfig({ apply: true, backupId: firstId }), {
    ...c2,
    log: silent,
  });
  assert.equal(older.backupId, firstId);
  assert.deepEqual(target2.objects.get("portfolio-media/logo.png"), LOGO_PNG);
});

test("incomplete backup: dry-run reports missing-remote, apply refuses upfront", async () => {
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket);
  const backupId = await seedBackup(dest);
  dest.store.delete(`${PREFIX}/${backupId}/objects/survey-deliverables/reports/q4.pdf`);
  const target = emptyTarget();

  const c1 = clientsFor(target, dest);
  const dryRun = await runRestore(baseRestoreConfig(), { ...c1, log: silent });
  assert.equal(dryRun.plan.filter((p) => p.action === "missing-remote").length, 1);

  const c2 = clientsFor(target, dest);
  await assert.rejects(
    () => runRestore(baseRestoreConfig({ apply: true }), { ...c2, log: silent }),
    { message: /incomplete.*refusing a partial restore/s },
  );
  assert.equal(target.objects.size, 0);
});

test("oversized manifest entries are refused before their payload is downloaded", async () => {
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket);
  await seedBackup(dest);
  const target = emptyTarget();
  const { supabase, s3, s3Mock } = clientsFor(target, dest);

  await assert.rejects(
    () =>
      runRestore(baseRestoreConfig({ apply: true, maxObjectBytes: 4 }), {
        supabase,
        s3,
        log: silent,
      }),
    { message: /above the 4-byte per-object limit.*refusing before download/s },
  );
  const payloadDownloads = s3Mock.requests.filter(
    (r) => r.method === "GET" && r.url.includes("/objects/"),
  );
  assert.equal(payloadDownloads.length, 0, "oversized payload must not be downloaded");
  assert.equal(target.objects.size, 0);
});

test("dry-run skipped counts only skip-existing entries, not the whole plan", async () => {
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket);
  await seedBackup(dest);
  const target = emptyTarget();
  target.objects.set("portfolio-media/logo.png", Buffer.from("locally-modified"));
  const { supabase, s3 } = clientsFor(target, dest);

  const result = await runRestore(baseRestoreConfig(), { supabase, s3, log: silent });
  assert.equal(result.dryRun, true);
  assert.equal(result.plan.length, 3);
  assert.equal(result.skipped, 1);
  assert.equal(result.plan.filter((p) => p.action === "skip-existing").length, 1);
});

test("latest resolution ignores unrelated non-timestamp folders under the prefix", async () => {
  // Regression: resolveLatestBackupId must not treat arbitrary folders as
  // backups, even when they sort last lexicographically.
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket);
  const backupId = await seedBackup(dest);
  dest.store.set(`${PREFIX}/zzz-not-a-backup/manifest.json`, "decoy");
  dest.store.set(`${PREFIX}/random-folder/object.bin`, "decoy");
  const target = emptyTarget();
  const { supabase, s3 } = clientsFor(target, dest);

  const result = await runRestore(baseRestoreConfig({ apply: true }), { supabase, s3, log: silent });
  assert.equal(result.backupId, backupId);
  assert.equal(result.uploaded, 3);
});

test("legacy second-precision backup ids remain restorable", async () => {
  // Backward compatibility: a backup written by the old second-precision
  // format must still restore by explicit id and resolve as latest.
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket);
  const newId = await seedBackup(dest);
  const legacyId = "20251228T015900Z";
  // Rewrite the store keys from the new id to the legacy id.
  const renamed = new Map<string, Buffer>();
  for (const [key, value] of dest.store) {
    renamed.set(key.replace(`${PREFIX}/${newId}/`, `${PREFIX}/${legacyId}/`), value);
  }
  dest.store.clear();
  for (const [key, value] of renamed) dest.store.set(key, value);

  // Explicit legacy id.
  const target1 = emptyTarget();
  const c1 = clientsFor(target1, dest);
  const explicit = await runRestore(baseRestoreConfig({ apply: true, backupId: legacyId }), {
    ...c1,
    log: silent,
  });
  assert.equal(explicit.backupId, legacyId);
  assert.deepEqual(target1.objects.get("portfolio-media/logo.png"), LOGO_PNG);

  // Latest resolution also finds the legacy backup.
  const target2 = emptyTarget();
  const c2 = clientsFor(target2, dest);
  const latest = await runRestore(baseRestoreConfig({ apply: true }), { ...c2, log: silent });
  assert.equal(latest.backupId, legacyId);
  assert.deepEqual(target2.objects.get("survey-deliverables/reports/q4.pdf"), Q4_PDF);
});

test("an explicit invalid backup id is refused before anything happens", async () => {
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket);
  await seedBackup(dest);
  const target = emptyTarget();
  const { supabase, s3, s3Mock } = clientsFor(target, dest);

  await assert.rejects(
    () =>
      runRestore(baseRestoreConfig({ apply: true, backupId: "random-folder" }), {
        supabase,
        s3,
        log: silent,
      }),
    { message: /invalid backup id "random-folder"/ },
  );
  assert.equal(target.objects.size, 0);
  assert.equal(s3Mock.requests.length, 0, "refused before touching the destination");
});
