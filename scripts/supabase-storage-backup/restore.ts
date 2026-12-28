// Restore CLI: S3-compatible destination -> Supabase Storage.
//
// Usage:
//   node scripts/supabase-storage-backup/restore.ts [flags]
//
// Flags:
//   --backup=ID               backup id to restore (default: newest under the prefix)
//   --buckets=a,b             only these bucket ids (default: all in the manifest)
//   --prefix=PREFIX           destination key prefix
//   --apply                   actually upload (without it this is a dry-run)
//   --overwrite               replace existing objects (requires --apply; destructive)
//   --create-missing-buckets  create destination buckets missing from the project
//                             (after all payloads pass verification)
//   --max-object-bytes=N      per-object size limit (default env BACKUP_MAX_OBJECT_BYTES
//                             or 536870912)
//   --help                    show this help
//
// Dry-run is the default: without --apply nothing is modified. Existing
// objects are skipped unless --overwrite is passed. In an apply run every
// payload is downloaded, decrypted and verified against the manifest SHA-256
// BEFORE anything is written to the destination.
//
// Required env: same as backup.ts, plus BACKUP_ENCRYPTION_PASSPHRASE when the
// backup being restored is encrypted. See STORAGE_BACKUP_RESTORE.md.

import { loadRestoreConfig, ConfigError } from "./lib/config.ts";
import { runRestore } from "./lib/restore.ts";
import { SupabaseStorageClient } from "./lib/supabase.ts";
import { S3Client } from "./lib/s3.ts";

const USAGE = `Supabase Storage restore from an S3-compatible destination.

Usage: node scripts/supabase-storage-backup/restore.ts [flags]

Flags:
  --backup=ID               backup id to restore (default: newest)
  --buckets=a,b             only these bucket ids (default: all in the manifest)
  --prefix=PREFIX           destination key prefix
  --apply                   actually upload (default: dry-run, changes nothing)
  --overwrite               replace existing objects (requires --apply)
  --create-missing-buckets  create missing destination buckets
  --max-object-bytes=N      per-object size limit (default 536870912)
  --help                    show this help

Required env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, BACKUP_S3_ENDPOINT,
BACKUP_S3_REGION, BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID,
BACKUP_S3_SECRET_ACCESS_KEY, plus BACKUP_ENCRYPTION_PASSPHRASE for
encrypted backups.`;

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes("--help")) {
    console.log(USAGE);
    return;
  }
  let config;
  try {
    config = loadRestoreConfig(process.env, argv);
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
    await runRestore(config, { supabase, s3 });
  } catch (error) {
    console.error(`restore failed: ${(error as Error).message}`);
    process.exitCode = 1;
  }
}

await main();
