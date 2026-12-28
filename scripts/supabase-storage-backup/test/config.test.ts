import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ConfigError,
  DEFAULT_MAX_OBJECT_BYTES,
  DEFAULT_PREFIX,
  loadBackupConfig,
  loadRestoreConfig,
  parseArgs,
} from "../lib/config.ts";

const FULL_ENV = {
  SUPABASE_URL: "https://project.supabase.co/",
  SUPABASE_SERVICE_ROLE_KEY: "service-key",
  BACKUP_S3_ENDPOINT: "https://s3.example.com",
  BACKUP_S3_REGION: "us-east-1",
  BACKUP_S3_BUCKET: "backups",
  BACKUP_S3_ACCESS_KEY_ID: "AKID",
  BACKUP_S3_SECRET_ACCESS_KEY: "secret",
  BACKUP_ENCRYPTION_PASSPHRASE: "pw",
};

test("parseArgs handles --key=value, --key value, flags and positionals", () => {
  const args = parseArgs(
    ["--keep=5", "--buckets", "a,b", "--dry-run", "positional"],
    new Set(["dry-run"]),
  );
  assert.equal(args.values.get("keep"), "5");
  assert.equal(args.values.get("buckets"), "a,b");
  assert.ok(args.flags.has("dry-run"));
  assert.equal(args.values.get("dry-run"), undefined);
  assert.equal(args.values.get("positional"), undefined);
});

test("boolean flags never swallow a following positional argument", () => {
  // Regression: `--dry-run extra` must still enable dry-run.
  const config = loadBackupConfig(FULL_ENV, ["--dry-run", "extra"]);
  assert.equal(config.dryRun, true);
  const restore = loadRestoreConfig(FULL_ENV, ["--apply", "extra"]);
  assert.equal(restore.apply, true);
});

test("backup config lists every missing required variable", () => {
  assert.throws(() => loadBackupConfig({}, []), (error: unknown) => {
    assert.ok(error instanceof ConfigError);
    const message = (error as Error).message;
    for (const name of [
      "SUPABASE_URL",
      "SUPABASE_SERVICE_ROLE_KEY",
      "BACKUP_S3_ENDPOINT",
      "BACKUP_S3_REGION",
      "BACKUP_S3_BUCKET",
      "BACKUP_S3_ACCESS_KEY_ID",
      "BACKUP_S3_SECRET_ACCESS_KEY",
    ]) {
      assert.ok(message.includes(name), `expected message to name ${name}`);
    }
    return true;
  });
});

test("backup config defaults: all buckets, no retention, not dry-run, default prefix", () => {
  const config = loadBackupConfig(FULL_ENV, []);
  assert.equal(config.supabaseUrl, "https://project.supabase.co");
  assert.equal(config.s3.prefix, DEFAULT_PREFIX);
  assert.equal(config.buckets, undefined);
  assert.equal(config.applyRetention, false);
  assert.equal(config.dryRun, false);
  assert.equal(config.retentionKeep, undefined);
  assert.equal(config.encryptionPassphrase, "pw");
  assert.equal(config.allowUnencrypted, false);
  assert.equal(config.maxObjectBytes, DEFAULT_MAX_OBJECT_BYTES);
});

test("backup refuses to run unencrypted without the explicit opt-in", () => {
  const env = { ...FULL_ENV };
  delete (env as Record<string, string>).BACKUP_ENCRYPTION_PASSPHRASE;
  assert.throws(() => loadBackupConfig(env, []), (error: unknown) => {
    assert.ok(error instanceof ConfigError);
    assert.match((error as Error).message, /--allow-unencrypted/);
    assert.match((error as Error).message, /BACKUP_ENCRYPTION_PASSPHRASE/);
    return true;
  });
  // Explicit opt-in works and is recorded.
  const config = loadBackupConfig(env, ["--allow-unencrypted"]);
  assert.equal(config.encryptionPassphrase, undefined);
  assert.equal(config.allowUnencrypted, true);
});

test("max object bytes comes from flag, env, or the default", () => {
  assert.equal(loadBackupConfig(FULL_ENV, ["--max-object-bytes=1024"]).maxObjectBytes, 1024);
  assert.equal(
    loadBackupConfig({ ...FULL_ENV, BACKUP_MAX_OBJECT_BYTES: "2048" }, []).maxObjectBytes,
    2048,
  );
  assert.equal(loadBackupConfig(FULL_ENV, []).maxObjectBytes, DEFAULT_MAX_OBJECT_BYTES);
  assert.throws(() => loadBackupConfig(FULL_ENV, ["--max-object-bytes=-5"]), ConfigError);
  assert.throws(() => loadBackupConfig(FULL_ENV, ["--max-object-bytes=abc"]), ConfigError);
});

test("backup config parses flags and env fallbacks", () => {
  const config = loadBackupConfig(
    { ...FULL_ENV, BACKUP_RETENTION_KEEP: "7", BACKUP_ENCRYPTION_PASSPHRASE: "pw" },
    ["--dry-run", "--apply-retention", "--buckets=a, b", "--prefix=custom/prefix/"],
  );
  assert.equal(config.dryRun, true);
  assert.equal(config.applyRetention, true);
  assert.deepEqual(config.buckets, ["a", "b"]);
  assert.equal(config.s3.prefix, "custom/prefix");
  assert.equal(config.retentionKeep, 7);
  assert.equal(config.encryptionPassphrase, "pw");
});

test("--keep overrides BACKUP_RETENTION_KEEP", () => {
  const config = loadBackupConfig({ ...FULL_ENV, BACKUP_RETENTION_KEEP: "7" }, ["--keep=3"]);
  assert.equal(config.retentionKeep, 3);
});

test("invalid keep count is a config error", () => {
  assert.throws(() => loadBackupConfig(FULL_ENV, ["--keep=abc"]), ConfigError);
  assert.throws(() => loadBackupConfig(FULL_ENV, ["--keep=-2"]), ConfigError);
});

test("restore defaults to dry-run (apply=false)", () => {
  const config = loadRestoreConfig(FULL_ENV, []);
  assert.equal(config.apply, false);
  assert.equal(config.overwrite, false);
  assert.equal(config.createMissingBuckets, false);
  assert.equal(config.backupId, undefined);
});

test("restore rejects --overwrite without --apply", () => {
  assert.throws(() => loadRestoreConfig(FULL_ENV, ["--overwrite"]), (error: unknown) => {
    assert.ok(error instanceof ConfigError);
    assert.match((error as Error).message, /--overwrite requires --apply/);
    return true;
  });
});

test("restore accepts --apply --overwrite and --backup", () => {
  const config = loadRestoreConfig(FULL_ENV, [
    "--apply",
    "--overwrite",
    "--backup=20250101T000000Z",
    "--create-missing-buckets",
  ]);
  assert.equal(config.apply, true);
  assert.equal(config.overwrite, true);
  assert.equal(config.backupId, "20250101T000000Z");
  assert.equal(config.createMissingBuckets, true);
});

test("restore validates the --backup id (new and legacy formats accepted)", () => {
  assert.equal(
    loadRestoreConfig(FULL_ENV, ["--backup=20251228T015900.123Z"]).backupId,
    "20251228T015900.123Z",
  );
  assert.equal(
    loadRestoreConfig(FULL_ENV, ["--backup=20251228T015900Z"]).backupId,
    "20251228T015900Z",
  );
  assert.throws(() => loadRestoreConfig(FULL_ENV, ["--backup=random-folder"]), (error: unknown) => {
    assert.ok(error instanceof ConfigError);
    assert.match((error as Error).message, /--backup must be a valid backup id/);
    return true;
  });
  assert.throws(() => loadRestoreConfig(FULL_ENV, ["--backup=20251340T000000Z"]), ConfigError);
});

test("S3 endpoint with a path component is rejected at config validation", () => {
  // Regression: signing covers only /<bucket>/<key>, so a path endpoint would
  // produce a request URL whose path differs from the signed path.
  assert.throws(
    () => loadBackupConfig({ ...FULL_ENV, BACKUP_S3_ENDPOINT: "https://s3.example.com/base" }, []),
    (error: unknown) => {
      assert.ok(error instanceof ConfigError);
      assert.match((error as Error).message, /must not contain a path component/);
      return true;
    },
  );
  assert.throws(
    () => loadBackupConfig({ ...FULL_ENV, BACKUP_S3_ENDPOINT: "https://s3.example.com/base/" }, []),
    ConfigError,
  );
  assert.throws(
    () => loadBackupConfig({ ...FULL_ENV, BACKUP_S3_ENDPOINT: "not-a-url" }, []),
    ConfigError,
  );
  assert.throws(
    () =>
      loadBackupConfig({ ...FULL_ENV, BACKUP_S3_ENDPOINT: "https://s3.example.com/?x=1" }, []),
    ConfigError,
  );
  // Host-only endpoints, with or without port and trailing slash, are fine.
  assert.equal(loadBackupConfig(FULL_ENV, []).s3.endpoint, "https://s3.example.com");
  assert.equal(
    loadBackupConfig({ ...FULL_ENV, BACKUP_S3_ENDPOINT: "https://minio.local:9000/" }, []).s3
      .endpoint,
    "https://minio.local:9000/",
  );
});
