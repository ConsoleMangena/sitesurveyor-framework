// Tests for doctor.ts. Every check runs against injected fakes or pure
// functions: no test performs a network call. The live-check tests build the
// REAL SupabaseStorageClient and S3Client on top of createMockFetch, so the
// recorded requests prove the doctor only ever issues read-only (GET) calls
// and that the S3 listing is bounded to a single page (pagination is never
// followed).

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DOCTOR_LIST_MAX_KEYS,
  DOCTOR_LIST_MAX_PAGES,
  REQUIRED_ENV_VARS,
  SECRET_ENV_VARS,
  checkNodeVersion,
  formatReport,
  redactSecrets,
  runDoctor,
  runLiveChecks,
  runOfflineChecks,
  type LiveDeps,
} from "../doctor.ts";
import { S3Client } from "../lib/s3.ts";
import { SupabaseStorageClient } from "../lib/supabase.ts";
import {
  TEST_S3_SETTINGS,
  createFakeS3,
  createFakeSupabase,
  createMockFetch,
} from "./helpers.ts";

// Canary values: any appearance of these in doctor output is a redaction bug.
const FULL_ENV = {
  SUPABASE_URL: "https://project.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "canary-service-key-0001",
  BACKUP_S3_ENDPOINT: "https://s3.example.com",
  BACKUP_S3_REGION: "us-east-1",
  BACKUP_S3_BUCKET: "backups",
  BACKUP_S3_ACCESS_KEY_ID: "canary-access-key-0002",
  BACKUP_S3_SECRET_ACCESS_KEY: "canary-secret-key-0003",
  BACKUP_ENCRYPTION_PASSPHRASE: "canary-passphrase-0004",
};

const CANARIES = [
  FULL_ENV.SUPABASE_SERVICE_ROLE_KEY,
  FULL_ENV.BACKUP_S3_ACCESS_KEY_ID,
  FULL_ENV.BACKUP_S3_SECRET_ACCESS_KEY,
  FULL_ENV.BACKUP_ENCRYPTION_PASSPHRASE,
];

function assertNoCanaries(text: string): void {
  for (const canary of CANARIES) {
    assert.ok(!text.includes(canary), `output leaked secret value: ${canary}`);
    assert.ok(
      !text.includes(encodeURIComponent(canary)),
      `output leaked URL-encoded secret value: ${canary}`,
    );
  }
}

function findCheck(checks: { id: string }[], id: string) {
  const found = checks.find((c) => c.id === id);
  assert.ok(found, `expected a check with id "${id}"`);
  return found;
}

/* ------------------------------------------------------------------ */
/* Import safety                                                       */
/* ------------------------------------------------------------------ */

test("importing doctor.ts does not run the CLI (no exit code, no report)", () => {
  // If the main() guard failed, importing this module would have run the
  // offline checks against the (unconfigured) test process env and set a
  // non-zero exit code.
  assert.equal(process.exitCode, undefined);
});

/* ------------------------------------------------------------------ */
/* Node version                                                        */
/* ------------------------------------------------------------------ */

test("checkNodeVersion accepts versions with built-in type stripping", () => {
  for (const version of ["v22.18.0", "v22.24.0", "v23.6.0", "v24.0.0", "v26.3.0"]) {
    assert.equal(checkNodeVersion(version).status, "pass", version);
  }
});

test("checkNodeVersion rejects versions without default type stripping", () => {
  for (const version of ["v20.11.0", "v22.17.9", "v23.5.0", "v18.19.0"]) {
    const check = checkNodeVersion(version);
    assert.equal(check.status, "fail", version);
    assert.match(check.message, /22\.18/);
  }
  assert.equal(checkNodeVersion("not-a-version").status, "fail");
});

/* ------------------------------------------------------------------ */
/* Offline checks                                                      */
/* ------------------------------------------------------------------ */

test("offline checks pass with a complete configuration and leak no secrets", () => {
  const checks = runOfflineChecks(FULL_ENV, "v22.24.0");
  assert.ok(checks.every((c) => c.status !== "fail"), JSON.stringify(checks));
  assert.equal(findCheck(checks, "encryption").status, "pass");
  assert.equal(findCheck(checks, "required-env").status, "pass");
  assert.equal(findCheck(checks, "s3-endpoint").status, "pass");
  assert.equal(findCheck(checks, "supabase-url").status, "pass");
  assertNoCanaries(JSON.stringify(checks));
});

test("offline checks name every missing required variable, values never printed", () => {
  const checks = runOfflineChecks({}, "v22.24.0");
  const required = findCheck(checks, "required-env");
  assert.equal(required.status, "fail");
  for (const name of REQUIRED_ENV_VARS) {
    assert.ok(required.message.includes(name), `expected message to name ${name}`);
  }
  // Format checks are skipped (not duplicated) when the variable is absent.
  assert.equal(checks.find((c) => c.id === "s3-endpoint"), undefined);
  assert.equal(checks.find((c) => c.id === "supabase-url"), undefined);
  // Encryption is a policy check, so it fails loudly on its own.
  assert.equal(findCheck(checks, "encryption").status, "fail");
  assertNoCanaries(JSON.stringify(checks));
});

test("S3 endpoint must be a host-only http(s) URL (mirrors config validation)", () => {
  const cases: [string, "pass" | "fail"][] = [
    ["https://s3.example.com", "pass"],
    ["https://s3.example.com/", "pass"],
    ["https://minio.local:9000", "pass"],
    ["http://127.0.0.1:9000", "pass"],
    ["https://s3.example.com/base", "fail"],
    ["https://s3.example.com/base/", "fail"],
    ["https://s3.example.com/?x=1", "fail"],
    ["https://user:pw@s3.example.com", "fail"],
    ["ftp://s3.example.com", "fail"],
    ["not-a-url", "fail"],
  ];
  for (const [endpoint, expected] of cases) {
    const checks = runOfflineChecks({ ...FULL_ENV, BACKUP_S3_ENDPOINT: endpoint }, "v22.24.0");
    assert.equal(findCheck(checks, "s3-endpoint").status, expected, endpoint);
  }
});

test("SUPABASE_URL must be http(s) without credentials; a path only warns", () => {
  const ok = runOfflineChecks(FULL_ENV, "v22.24.0");
  assert.equal(findCheck(ok, "supabase-url").status, "pass");

  const withPath = runOfflineChecks(
    { ...FULL_ENV, SUPABASE_URL: "https://example.com/supabase" },
    "v22.24.0",
  );
  assert.equal(findCheck(withPath, "supabase-url").status, "warn");

  for (const bad of [
    "ftp://project.supabase.co",
    "https://user:pw@project.supabase.co",
    "https://project.supabase.co/?x=1",
    "not-a-url",
  ]) {
    const checks = runOfflineChecks({ ...FULL_ENV, SUPABASE_URL: bad }, "v22.24.0");
    assert.equal(findCheck(checks, "supabase-url").status, "fail", bad);
  }
});

test("missing encryption passphrase fails the encryption check without printing values", () => {
  const env = { ...FULL_ENV };
  delete (env as Record<string, string>).BACKUP_ENCRYPTION_PASSPHRASE;
  const checks = runOfflineChecks(env, "v22.24.0");
  const encryption = findCheck(checks, "encryption");
  assert.equal(encryption.status, "fail");
  assert.match(encryption.message, /BACKUP_ENCRYPTION_PASSPHRASE/);
  assertNoCanaries(JSON.stringify(checks));
});

test("a session token warns because temporary credentials can expire", () => {
  const checks = runOfflineChecks(
    { ...FULL_ENV, BACKUP_S3_SESSION_TOKEN: "canary-session-0005" },
    "v22.24.0",
  );
  assert.equal(findCheck(checks, "s3-session-token").status, "warn");
  assertNoCanaries(JSON.stringify(checks));
});

test("the effective prefix comes from BACKUP_S3_PREFIX or the default", () => {
  const custom = runOfflineChecks({ ...FULL_ENV, BACKUP_S3_PREFIX: "/prod/backups/" }, "v22.24.0");
  assert.match(findCheck(custom, "s3-prefix").message, /"prod\/backups"/);
  const dflt = runOfflineChecks(FULL_ENV, "v22.24.0");
  assert.match(findCheck(dflt, "s3-prefix").message, /"supabase-storage-backups"/);
});

/* ------------------------------------------------------------------ */
/* Redaction                                                           */
/* ------------------------------------------------------------------ */

test("redactSecrets replaces raw and URL-encoded secret values", () => {
  const env = { ...FULL_ENV, BACKUP_S3_SESSION_TOKEN: "token with spaces/and+symbols=" };
  const leaked =
    `key ${env.SUPABASE_SERVICE_ROLE_KEY} secret ${env.BACKUP_S3_SECRET_ACCESS_KEY} ` +
    `encoded ${encodeURIComponent(env.BACKUP_S3_SESSION_TOKEN)}`;
  const redacted = redactSecrets(leaked, env);
  assert.ok(!redacted.includes(env.SUPABASE_SERVICE_ROLE_KEY));
  assert.ok(!redacted.includes(env.BACKUP_S3_SECRET_ACCESS_KEY));
  assert.ok(!redacted.includes(encodeURIComponent(env.BACKUP_S3_SESSION_TOKEN)));
  assert.match(redacted, /\*\*\*/);
  // Non-secret text passes through untouched.
  assert.equal(redactSecrets("bucket backups listed", env), "bucket backups listed");
  // Every declared secret variable is covered by the redactor.
  for (const name of SECRET_ENV_VARS) {
    const value = `value-of-${name}`;
    assert.equal(redactSecrets(`leak ${value} here`, { [name]: value }), "leak *** here");
  }
});

test("formatReport sweeps every line through the redactor", () => {
  const report = {
    checks: [
      { id: "x", status: "fail" as const, message: `echoed ${FULL_ENV.BACKUP_S3_SECRET_ACCESS_KEY}` },
    ],
    ok: false,
  };
  const output = formatReport(report, FULL_ENV, true);
  assertNoCanaries(output);
  assert.match(output, /\*\*\*/);
  assert.match(output, /Summary: 0 passed, 0 warning\(s\), 1 failed/);
});

/* ------------------------------------------------------------------ */
/* Live checks (real clients on mock fetch; read-only proof)           */
/* ------------------------------------------------------------------ */

function liveFixture() {
  const supabase = createFakeSupabase({
    buckets: [
      { id: "portfolio-media", public: true },
      { id: "survey-deliverables", public: false },
    ],
  });
  const s3 = createFakeS3("backups", {
    "supabase-storage-backups/20251227T015900.000Z/manifest.json.enc": "old",
    "supabase-storage-backups/20251228T015900.000Z/manifest.json.enc": "new",
    "supabase-storage-backups/not-a-backup/notes.txt": "ignored",
  });
  const supabaseMock = createMockFetch(supabase.handler);
  const s3Mock = createMockFetch(s3.handler);
  const deps: LiveDeps = {
    supabase: new SupabaseStorageClient(
      { url: FULL_ENV.SUPABASE_URL, serviceRoleKey: FULL_ENV.SUPABASE_SERVICE_ROLE_KEY },
      supabaseMock.fetchImpl,
    ),
    s3: new S3Client({ ...TEST_S3_SETTINGS, bucket: "backups" }, s3Mock.fetchImpl),
  };
  return { deps, supabaseMock, s3Mock };
}

test("live checks pass against fakes and issue READ-ONLY (GET) requests only", async () => {
  const { deps, supabaseMock, s3Mock } = liveFixture();
  const checks = await runLiveChecks(FULL_ENV, deps);
  assert.ok(checks.every((c) => c.status === "pass"), JSON.stringify(checks));

  const buckets = findCheck(checks, "live-supabase-buckets");
  assert.match(buckets.message, /2 bucket\(s\)/);
  assert.match(buckets.message, /portfolio-media/);
  assert.match(buckets.message, /survey-deliverables/);

  const destination = findCheck(checks, "live-s3-destination");
  assert.match(destination.message, /2 existing backup\(s\)/);
  assert.match(destination.message, /newest: 20251228T015900\.000Z/);
  // The non-backup folder under the prefix is not counted as a backup.
  assert.ok(!destination.message.includes("not-a-backup"));

  // Safety property: every request the doctor made was a GET with no body —
  // no upload, delete, bucket creation or restore is possible.
  const requests = [...supabaseMock.requests, ...s3Mock.requests];
  assert.ok(requests.length >= 2, "expected at least the two list calls");
  for (const req of requests) {
    assert.equal(req.method, "GET", `unexpected ${req.method} ${req.url}`);
    assert.equal(req.body.length, 0, `unexpected body on ${req.url}`);
  }
  const s3List = s3Mock.requests.find((r) => r.url.includes("list-type=2"));
  assert.ok(s3List, "expected an S3 ListObjectsV2 call");
  assert.match(s3List.url, /delimiter=/);
  assert.match(s3List.url, /prefix=supabase-storage-backups/);
  // Bounded listing: max-keys is sent, no continuation token is ever used,
  // and exactly one S3 request is made.
  const s3Url = new URL(s3List.url);
  assert.equal(s3Url.searchParams.get("max-keys"), String(DOCTOR_LIST_MAX_KEYS));
  assert.equal(s3Url.searchParams.has("continuation-token"), false);
  assert.equal(s3Mock.requests.length, 1);
  const supabaseList = supabaseMock.requests.find((r) =>
    r.url.includes("/storage/v1/bucket"),
  );
  assert.ok(supabaseList, "expected a Supabase listBuckets call");

  assertNoCanaries(JSON.stringify(checks));
});

test("live checks report an empty destination (first backup has not run)", async () => {
  const supabaseMock = createMockFetch(
    createFakeSupabase({ buckets: [{ id: "a", public: false }] }).handler,
  );
  const s3Mock = createMockFetch(createFakeS3("backups").handler);
  const deps: LiveDeps = {
    supabase: new SupabaseStorageClient(
      { url: FULL_ENV.SUPABASE_URL, serviceRoleKey: FULL_ENV.SUPABASE_SERVICE_ROLE_KEY },
      supabaseMock.fetchImpl,
    ),
    s3: new S3Client({ ...TEST_S3_SETTINGS, bucket: "backups" }, s3Mock.fetchImpl),
  };
  const checks = await runLiveChecks(FULL_ENV, deps);
  assert.ok(checks.every((c) => c.status === "pass"), JSON.stringify(checks));
  assert.match(findCheck(checks, "live-s3-destination").message, /none yet/);
});

test("live doctor never follows S3 pagination: one bounded request on an endless listing", async () => {
  // Pin the bound itself: a single page of at most DOCTOR_LIST_MAX_KEYS.
  assert.equal(DOCTOR_LIST_MAX_PAGES, 1);
  // The provider always reports another page; the doctor must stop after one.
  let call = 0;
  const endlessS3 = createMockFetch(() => {
    call++;
    return {
      status: 200,
      body:
        "<?xml version=\"1.0\"?><ListBucketResult>" +
        `<CommonPrefixes><Prefix>supabase-storage-backups%2F2025010${call}T000000.000Z%2F</Prefix></CommonPrefixes>` +
        "<IsTruncated>true</IsTruncated>" +
        `<NextContinuationToken>tok-${call}</NextContinuationToken>` +
        "</ListBucketResult>",
    };
  });
  const supabaseMock = createMockFetch(
    createFakeSupabase({ buckets: [{ id: "a", public: false }] }).handler,
  );
  const deps: LiveDeps = {
    supabase: new SupabaseStorageClient(
      { url: FULL_ENV.SUPABASE_URL, serviceRoleKey: FULL_ENV.SUPABASE_SERVICE_ROLE_KEY },
      supabaseMock.fetchImpl,
    ),
    s3: new S3Client({ ...TEST_S3_SETTINGS, bucket: "backups" }, endlessS3.fetchImpl),
  };
  const checks = await runLiveChecks(FULL_ENV, deps);
  const destination = findCheck(checks, "live-s3-destination");
  assert.equal(destination.status, "pass");
  assert.equal(endlessS3.requests.length, 1, "pagination must not be followed");
  const url = new URL(endlessS3.requests[0].url);
  assert.equal(url.searchParams.get("max-keys"), String(DOCTOR_LIST_MAX_KEYS));
  assert.equal(url.searchParams.has("continuation-token"), false);
  // Partial listing is reported honestly, without a "newest" claim: S3
  // returns keys in lexicographic order, so the first page holds the OLDEST
  // backups, not the newest.
  assert.match(destination.message, /bounded to the first page/);
  assert.match(destination.message, /at least 1 backup\(s\) visible/);
  assert.ok(
    !destination.message.includes("newest:"),
    "must not claim a newest backup from a partial first page",
  );
  assertNoCanaries(JSON.stringify(checks));
});

test("live Supabase failure is reported and redacted even when the error echoes the key", async () => {
  const echoingMock = createMockFetch(() => ({
    status: 401,
    body: `invalid apikey ${FULL_ENV.SUPABASE_SERVICE_ROLE_KEY}`,
  }));
  const s3Mock = createMockFetch(createFakeS3("backups").handler);
  const deps: LiveDeps = {
    supabase: new SupabaseStorageClient(
      { url: FULL_ENV.SUPABASE_URL, serviceRoleKey: FULL_ENV.SUPABASE_SERVICE_ROLE_KEY },
      echoingMock.fetchImpl,
    ),
    s3: new S3Client({ ...TEST_S3_SETTINGS, bucket: "backups" }, s3Mock.fetchImpl),
  };
  const checks = await runLiveChecks(FULL_ENV, deps);
  const failed = findCheck(checks, "live-supabase-buckets");
  assert.equal(failed.status, "fail");
  assert.match(failed.message, /401/);
  assert.match(failed.message, /\*\*\*/);
  assertNoCanaries(JSON.stringify(checks));
  // The S3 check still ran and passed independently.
  assert.equal(findCheck(checks, "live-s3-destination").status, "pass");
});

test("live S3 failure (missing bucket) is reported and redacted", async () => {
  const supabaseMock = createMockFetch(
    createFakeSupabase({ buckets: [] }).handler,
  );
  const echoingMock = createMockFetch(() => ({
    status: 403,
    body: `<Error><Code>AccessDenied</Code><Message>bad ${FULL_ENV.BACKUP_S3_SECRET_ACCESS_KEY}</Message></Error>`,
  }));
  const deps: LiveDeps = {
    supabase: new SupabaseStorageClient(
      { url: FULL_ENV.SUPABASE_URL, serviceRoleKey: FULL_ENV.SUPABASE_SERVICE_ROLE_KEY },
      supabaseMock.fetchImpl,
    ),
    s3: new S3Client({ ...TEST_S3_SETTINGS, bucket: "backups" }, echoingMock.fetchImpl),
  };
  const checks = await runLiveChecks(FULL_ENV, deps);
  const failed = findCheck(checks, "live-s3-destination");
  assert.equal(failed.status, "fail");
  assert.match(failed.message, /403/);
  assert.match(failed.message, /bucket "backups"/);
  assertNoCanaries(JSON.stringify(checks));
});

/* ------------------------------------------------------------------ */
/* runDoctor orchestration                                             */
/* ------------------------------------------------------------------ */

test("runDoctor offline-only passes with a complete configuration", async () => {
  const report = await runDoctor({ env: FULL_ENV, nodeVersion: "v22.24.0" });
  assert.equal(report.ok, true);
  assert.equal(report.liveSkipped, undefined);
  assert.ok(!report.checks.some((c) => c.id.startsWith("live-")));
});

test("runDoctor skips live checks when an offline check fails", async () => {
  const report = await runDoctor({ env: {}, nodeVersion: "v22.24.0", live: true });
  assert.equal(report.ok, false);
  assert.ok(report.liveSkipped, "expected a skip reason");
  assert.match(report.liveSkipped, /offline check\(s\) failed/);
  assert.ok(!report.checks.some((c) => c.id.startsWith("live-")));
});

test("runDoctor runs live checks with injected read-only deps", async () => {
  const { deps } = liveFixture();
  const report = await runDoctor({ env: FULL_ENV, nodeVersion: "v22.24.0", live: true }, deps);
  assert.equal(report.ok, true);
  assert.equal(report.liveSkipped, undefined);
  assert.equal(findCheck(report.checks, "live-supabase-buckets").status, "pass");
  assert.equal(findCheck(report.checks, "live-s3-destination").status, "pass");
  assertNoCanaries(JSON.stringify(report));
});

test("runDoctor fails on an old Node version even with full configuration", async () => {
  const report = await runDoctor({ env: FULL_ENV, nodeVersion: "v20.0.0" });
  assert.equal(report.ok, false);
  assert.equal(findCheck(report.checks, "node-version").status, "fail");
});

test("runDoctor live failure makes the report not ok", async () => {
  const supabaseMock = createMockFetch(() => ({ status: 500, body: "boom" }));
  const s3Mock = createMockFetch(createFakeS3("backups").handler);
  const deps: LiveDeps = {
    supabase: new SupabaseStorageClient(
      { url: FULL_ENV.SUPABASE_URL, serviceRoleKey: FULL_ENV.SUPABASE_SERVICE_ROLE_KEY },
      supabaseMock.fetchImpl,
    ),
    s3: new S3Client({ ...TEST_S3_SETTINGS, bucket: "backups" }, s3Mock.fetchImpl),
  };
  const report = await runDoctor({ env: FULL_ENV, nodeVersion: "v22.24.0", live: true }, deps);
  assert.equal(report.ok, false);
  assert.equal(findCheck(report.checks, "live-supabase-buckets").status, "fail");
  assert.equal(findCheck(report.checks, "live-s3-destination").status, "pass");
});
