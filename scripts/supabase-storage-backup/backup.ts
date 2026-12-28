// Backup CLI: Supabase Storage -> S3-compatible destination.
//
// Usage:
//   node scripts/supabase-storage-backup/backup.ts [flags]
//
// Flags:
//   --dry-run             list buckets/objects and report; upload nothing
//   --buckets=a,b         only these bucket ids (default: all buckets)
//   --prefix=PREFIX       destination key prefix (default env BACKUP_S3_PREFIX
//                         or "supabase-storage-backups")
//   --keep=N              retention keep count (default env BACKUP_RETENTION_KEEP)
//   --apply-retention     actually delete backups beyond the keep count
//                         (without this flag retention is report-only)
//   --allow-unencrypted   explicit opt-out of encryption when
//                         BACKUP_ENCRYPTION_PASSPHRASE is not set (not recommended)
//   --max-object-bytes=N  per-object size limit (default env BACKUP_MAX_OBJECT_BYTES
//                         or 536870912); oversized objects are refused before download
//   --help                show this help
//
// Required env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, BACKUP_S3_ENDPOINT,
// BACKUP_S3_REGION, BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID,
// BACKUP_S3_SECRET_ACCESS_KEY, and BACKUP_ENCRYPTION_PASSPHRASE unless
// --allow-unencrypted is passed. See STORAGE_BACKUP_RESTORE.md.

import { loadBackupConfig, ConfigError } from "./lib/config.ts";
import { runBackup } from "./lib/backup.ts";
import { SupabaseStorageClient } from "./lib/supabase.ts";
import { S3Client } from "./lib/s3.ts";

const USAGE = `Supabase Storage backup to an S3-compatible destination.

Usage: node scripts/supabase-storage-backup/backup.ts [flags]

Flags:
  --dry-run           list and report only; upload nothing
  --buckets=a,b       only these bucket ids (default: all buckets)
  --prefix=PREFIX     destination key prefix
  --keep=N            retention keep count
  --apply-retention   actually delete backups beyond the keep count
  --allow-unencrypted explicitly opt out of encryption (not recommended)
  --max-object-bytes=N  per-object size limit (default 536870912)
  --help              show this help

Required env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, BACKUP_S3_ENDPOINT,
BACKUP_S3_REGION, BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID,
BACKUP_S3_SECRET_ACCESS_KEY, plus BACKUP_ENCRYPTION_PASSPHRASE unless
--allow-unencrypted is passed.
Optional env: BACKUP_S3_SESSION_TOKEN, BACKUP_S3_PREFIX,
BACKUP_RETENTION_KEEP, BACKUP_MAX_OBJECT_BYTES.`;

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes("--help")) {
    console.log(USAGE);
    return;
  }
  let config;
  try {
    config = loadBackupConfig(process.env, argv);
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(error.message);
      process.exitCode = 2;
      return;
    }
    throw error;
  }
  const supabase = new SupabaseStorageClient({
    url: config.supabaseUrl,
    serviceRoleKey: config.serviceRoleKey,
  });
  const s3 = new S3Client(config.s3);
  try {
    await runBackup(config, { supabase, s3 });
  } catch (error) {
    console.error(`backup failed: ${(error as Error).message}`);
    process.exitCode = 1;
  }
}

await main();
