import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { runBackup } from "../lib/backup.ts";
import type { BackupConfig } from "../lib/config.ts";
import { DEFAULT_MAX_OBJECT_BYTES } from "../lib/config.ts";
import { S3Client } from "../lib/s3.ts";
import { SupabaseStorageClient } from "../lib/supabase.ts";
import { decryptBuffer, isEncryptedPayload } from "../lib/crypto.ts";
import { parseManifest } from "../lib/manifest.ts";
import {
  FIXED_BACKUP_ID,
  FIXED_NOW,
  LOGO_PNG,
  Q4_PDF,
  TEAM_PHOTO,
  TEST_S3_SETTINGS,
  TEST_SERVICE_KEY,
  TEST_SUPABASE_URL,
  createFakeS3,
  createMockFetch,
  sourceFixture,
} from "./helpers.ts";

const PREFIX = TEST_S3_SETTINGS.prefix;

function baseConfig(overrides: Partial<BackupConfig> = {}): BackupConfig {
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

function makeClients(source: ReturnType<typeof sourceFixture>, s3: ReturnType<typeof createFakeS3>) {
  const supabaseMock = createMockFetch(source.handler);
  const s3Mock = createMockFetch(s3.handler);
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

test("backup uploads every object and a manifest with correct keys, sizes and hashes", async () => {
  const source = sourceFixture();
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket);
  const { supabase, s3, s3Mock } = makeClients(source, dest);

  const result = await runBackup(baseConfig(), {
    supabase,
    s3,
    now: () => FIXED_NOW,
    log: silent,
  });

  assert.equal(result.backupId, FIXED_BACKUP_ID);
  assert.equal(result.dryRun, false);
  assert.equal(result.totalObjects, 3);
  assert.equal(result.totalBytes, LOGO_PNG.length + TEAM_PHOTO.length + Q4_PDF.length);

  const root = `${PREFIX}/${FIXED_BACKUP_ID}`;
  // Objects land at objects/<bucket>/<key> with byte-identical content.
  assert.deepEqual(dest.store.get(`${root}/objects/portfolio-media/logo.png`), LOGO_PNG);
  assert.deepEqual(
    dest.store.get(`${root}/objects/portfolio-media/photos/team photo.jpg`),
    TEAM_PHOTO,
  );
  assert.deepEqual(dest.store.get(`${root}/objects/survey-deliverables/reports/q4.pdf`), Q4_PDF);

  // Manifest is the commit record, written last.
  const manifestRaw = dest.store.get(`${root}/manifest.json`);
  assert.ok(manifestRaw, "manifest.json must exist");
  const manifest = parseManifest(manifestRaw.toString("utf8"));
  assert.equal(manifest.version, 1);
  assert.equal(manifest.backupId, FIXED_BACKUP_ID);
  assert.equal(manifest.encryption.algorithm, "none");
  assert.equal(manifest.buckets.length, 2);

  const portfolio = manifest.buckets.find((b) => b.id === "portfolio-media")!;
  assert.equal(portfolio.public, true);
  assert.deepEqual(
    portfolio.objects.map((o) => o.key).sort(),
    ["logo.png", "photos/team photo.jpg"],
  );
  // Hashes verified against an independent calculation from the fixtures.
  for (const obj of portfolio.objects) {
    const expected =
      obj.key === "logo.png"
        ? createHash("sha256").update(LOGO_PNG).digest("hex")
        : createHash("sha256").update(TEAM_PHOTO).digest("hex");
    assert.equal(obj.sha256, expected, `sha256 for ${obj.key}`);
  }
  const logo = portfolio.objects.find((o) => o.key === "logo.png")!;
  assert.equal(logo.size, LOGO_PNG.length);
  assert.equal(logo.contentType, "image/png");
  const deliverables = manifest.buckets.find((b) => b.id === "survey-deliverables")!;
  assert.equal(deliverables.public, false);

  // Manifest is uploaded after all objects (it is the commit record).
  const putKeys = s3Mock.requests.filter((r) => r.method === "PUT").map((r) => r.url);
  assert.equal(putKeys[putKeys.length - 1], `https://s3.example.com/backups/${root}/manifest.json`);
  // Nothing was deleted.
  assert.equal(s3Mock.requests.filter((r) => r.method === "POST").length, 0);
});

test("encrypted backup stores ciphertext that only the passphrase can read", async () => {
  const source = sourceFixture();
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket);
  const { supabase, s3 } = makeClients(source, dest);
  const passphrase = "correct horse battery staple";

  await runBackup(baseConfig({ encryptionPassphrase: passphrase }), {
    supabase,
    s3,
    now: () => FIXED_NOW,
    log: silent,
  });

  const root = `${PREFIX}/${FIXED_BACKUP_ID}`;
  const storedLogo = dest.store.get(`${root}/objects/portfolio-media/logo.png.enc`)!;
  assert.ok(storedLogo, "encrypted object must exist with .enc suffix");
  assert.ok(isEncryptedPayload(storedLogo));
  assert.notDeepEqual(storedLogo, LOGO_PNG);
  assert.deepEqual(decryptBuffer(storedLogo, passphrase), LOGO_PNG);
  assert.throws(() => decryptBuffer(storedLogo, "wrong passphrase"));

  const manifestRaw = dest.store.get(`${root}/manifest.json.enc`)!;
  assert.ok(manifestRaw, "encrypted manifest must exist");
  const manifest = parseManifest(decryptBuffer(manifestRaw, passphrase).toString("utf8"));
  assert.equal(manifest.encryption.algorithm, "aes-256-gcm");
  assert.equal(manifest.buckets.length, 2);
});

test("dry-run lists and reports without uploading anything", async () => {
  const source = sourceFixture();
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket);
  const { supabase, s3, s3Mock } = makeClients(source, dest);

  const result = await runBackup(baseConfig({ dryRun: true }), {
    supabase,
    s3,
    now: () => FIXED_NOW,
    log: silent,
  });

  assert.equal(result.dryRun, true);
  assert.equal(result.totalObjects, 3);
  assert.equal(dest.store.size, 0);
  assert.equal(s3Mock.requests.length, 0, "dry-run must not touch the destination at all");
});

test("bucket filter backs up only the requested buckets and warns about missing ones", async () => {
  const source = sourceFixture();
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket);
  const { supabase, s3 } = makeClients(source, dest);
  const logs: string[] = [];

  const result = await runBackup(baseConfig({ buckets: ["portfolio-media", "no-such-bucket"] }), {
    supabase,
    s3,
    now: () => FIXED_NOW,
    log: (m) => logs.push(m),
  });

  assert.equal(result.totalObjects, 2);
  assert.ok(logs.some((m) => m.includes("no-such-bucket") && m.includes("does not exist")));
  const manifest = parseManifest(
    dest.store.get(`${PREFIX}/${FIXED_BACKUP_ID}/manifest.json`)!.toString("utf8"),
  );
  assert.deepEqual(manifest.buckets.map((b) => b.id), ["portfolio-media"]);
});

test("retention is report-only without --apply-retention", async () => {
  const source = sourceFixture();
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket, {
    [`${PREFIX}/20250101T000000Z/manifest.json`]: "old-manifest",
    [`${PREFIX}/20250101T000000Z/objects/portfolio-media/logo.png`]: "old-logo",
    [`${PREFIX}/20250601T000000Z/manifest.json`]: "older-manifest",
  });
  const { supabase, s3, s3Mock } = makeClients(source, dest);

  const result = await runBackup(baseConfig({ retentionKeep: 1 }), {
    supabase,
    s3,
    now: () => FIXED_NOW,
    log: silent,
  });

  assert.deepEqual(result.retention?.keep, [FIXED_BACKUP_ID]);
  assert.deepEqual(result.retention?.remove, ["20250601T000000Z", "20250101T000000Z"]);
  assert.deepEqual(result.retention?.deleted, []);
  assert.equal(
    s3Mock.requests.filter((r) => r.method === "POST").length,
    0,
    "no deletion without --apply-retention",
  );
  assert.ok(dest.store.has(`${PREFIX}/20250101T000000Z/manifest.json`));
});

test("retention with --apply-retention deletes only backups beyond the keep count", async () => {
  const source = sourceFixture();
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket, {
    [`${PREFIX}/20250101T000000Z/manifest.json`]: "old-manifest",
    [`${PREFIX}/20250101T000000Z/objects/portfolio-media/logo.png`]: "old-logo",
    [`${PREFIX}/20250601T000000Z/manifest.json`]: "older-manifest",
  });
  const { supabase, s3 } = makeClients(source, dest);

  const result = await runBackup(baseConfig({ retentionKeep: 1, applyRetention: true }), {
    supabase,
    s3,
    now: () => FIXED_NOW,
    log: silent,
  });

  assert.deepEqual(result.retention?.deleted, ["20250601T000000Z", "20250101T000000Z"]);
  // Old backups are gone, the fresh one is intact.
  assert.equal(dest.store.has(`${PREFIX}/20250101T000000Z/manifest.json`), false);
  assert.equal(dest.store.has(`${PREFIX}/20250601T000000Z/manifest.json`), false);
  assert.ok(dest.store.has(`${PREFIX}/${FIXED_BACKUP_ID}/manifest.json`));
  assert.ok(dest.store.has(`${PREFIX}/${FIXED_BACKUP_ID}/objects/portfolio-media/logo.png`));
});

test("retention never deletes the backup written by the current run, even with keep=0", async () => {
  const source = sourceFixture();
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket, {
    [`${PREFIX}/20250101T000000Z/manifest.json`]: "old-manifest",
  });
  const { supabase, s3 } = makeClients(source, dest);

  const result = await runBackup(baseConfig({ retentionKeep: 0, applyRetention: true }), {
    supabase,
    s3,
    now: () => FIXED_NOW,
    log: silent,
  });

  assert.deepEqual(result.retention?.deleted, ["20250101T000000Z"]);
  assert.ok(dest.store.has(`${PREFIX}/${FIXED_BACKUP_ID}/manifest.json`));
  assert.ok(dest.store.has(`${PREFIX}/${FIXED_BACKUP_ID}/objects/portfolio-media/logo.png`));
});

test("retention ignores unrelated folders and manifest-less timestamped prefixes", async () => {
  // Regression test: deletion candidates must be valid timestamped backup ids
  // THAT CONTAIN A MANIFEST. Anything else under a shared prefix must survive
  // even an aggressive keep=0 apply-retention run.
  const source = sourceFixture();
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket, {
    // A real old backup: timestamped id + manifest -> deletion candidate.
    [`${PREFIX}/20250101T000000Z/manifest.json`]: "old-manifest",
    [`${PREFIX}/20250101T000000Z/objects/portfolio-media/logo.png`]: "old-logo",
    // Unrelated folder under the same prefix: never a candidate.
    [`${PREFIX}/random-folder/file.txt`]: "keep-me",
    [`${PREFIX}/notes.txt`]: "keep-me-too",
    // Timestamped id but NO manifest: not a complete backup, never a candidate.
    [`${PREFIX}/20300101T000000Z/objects/portfolio-media/logo.png`]: "keep-me-three",
  });
  const { supabase, s3 } = makeClients(source, dest);
  const logs: string[] = [];

  const result = await runBackup(baseConfig({ retentionKeep: 0, applyRetention: true }), {
    supabase,
    s3,
    now: () => FIXED_NOW,
    log: (m) => logs.push(m),
  });

  assert.deepEqual(result.retention?.deleted, ["20250101T000000Z"]);
  assert.equal(dest.store.has(`${PREFIX}/20250101T000000Z/manifest.json`), false);
  assert.equal(dest.store.has(`${PREFIX}/20250101T000000Z/objects/portfolio-media/logo.png`), false);
  // Everything that is not a complete timestamped backup survives.
  assert.ok(dest.store.has(`${PREFIX}/random-folder/file.txt`));
  assert.ok(dest.store.has(`${PREFIX}/notes.txt`));
  assert.ok(dest.store.has(`${PREFIX}/20300101T000000Z/objects/portfolio-media/logo.png`));
  assert.ok(dest.store.has(`${PREFIX}/${FIXED_BACKUP_ID}/manifest.json`));
  assert.ok(logs.some((m) => m.includes("ignoring") && m.includes("not timestamped backups")));
});

test("unencrypted backup is refused without the explicit opt-in", async () => {
  const source = sourceFixture();
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket);
  const { supabase, s3, s3Mock } = makeClients(source, dest);

  await assert.rejects(
    () =>
      runBackup(baseConfig({ allowUnencrypted: false }), {
        supabase,
        s3,
        now: () => FIXED_NOW,
        log: silent,
      }),
    { message: /refusing to create an unencrypted backup/ },
  );
  assert.equal(s3Mock.requests.length, 0, "refused backup must not touch the destination");
});

test("oversized objects are refused from the listing size before download", async () => {
  const source = sourceFixture();
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket);
  const { supabase, s3, supabaseMock, s3Mock } = makeClients(source, dest);

  await assert.rejects(
    () =>
      runBackup(baseConfig({ maxObjectBytes: 4 }), {
        supabase,
        s3,
        now: () => FIXED_NOW,
        log: silent,
      }),
    { message: /above the 4-byte per-object limit.*refusing before download/s },
  );
  // No object download was ever attempted: only bucket list + object list calls.
  const downloads = supabaseMock.requests.filter(
    (r) => r.method === "GET" && r.url.includes("/storage/v1/object/"),
  );
  assert.equal(downloads.length, 0, "oversized object must be refused before download");
  // The collision guard may list the destination, but nothing may be uploaded.
  const uploads = s3Mock.requests.filter((r) => r.method === "PUT");
  assert.equal(uploads.length, 0, "nothing may be uploaded when preflight fails");
});

test("backup ids carry millisecond precision", async () => {
  const source = sourceFixture();
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket);
  const { supabase, s3 } = makeClients(source, dest);

  const result = await runBackup(baseConfig(), {
    supabase,
    s3,
    now: () => new Date("2025-12-28T01:59:00.123Z"),
    log: silent,
  });
  assert.equal(result.backupId, "20251228T015900.123Z");
  assert.ok(dest.store.has(`${PREFIX}/20251228T015900.123Z/manifest.json`));
});

test("collision guard refuses to write into an existing backup prefix", async () => {
  const source = sourceFixture();
  // Someone (or an earlier run) already wrote under this exact backup id.
  const dest = createFakeS3(TEST_S3_SETTINGS.bucket, {
    [`${PREFIX}/${FIXED_BACKUP_ID}/manifest.json`]: "existing-manifest",
  });
  const { supabase, s3, s3Mock } = makeClients(source, dest);

  await assert.rejects(
    () =>
      runBackup(baseConfig(), {
        supabase,
        s3,
        now: () => FIXED_NOW,
        log: silent,
      }),
    { message: /already exists at the destination.*refusing to overwrite/s },
  );
  // The existing backup is untouched and nothing new was uploaded.
  assert.equal(dest.store.get(`${PREFIX}/${FIXED_BACKUP_ID}/manifest.json`)?.toString(), "existing-manifest");
  assert.equal(s3Mock.requests.filter((r) => r.method === "PUT").length, 0);
});
