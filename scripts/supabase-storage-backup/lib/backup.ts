// Backup orchestration: Supabase Storage -> manifest -> (optional encryption)
// -> S3-compatible destination, then optional retention.
//
// Safety properties:
// - The source is only ever read; nothing at the source is modified.
// - Backups are encrypted by default; running unencrypted requires the
//   explicit --allow-unencrypted opt-in (enforced again here, not only in
//   the config loader).
// - --dry-run lists and reports without uploading anything.
// - Backup ids carry millisecond precision, and a collision guard refuses
//   to write into a non-empty destination prefix. CI runs are serialized;
//   the local guard is check-then-act, so concurrent local runs are unsupported.
// - Objects larger than maxObjectBytes are refused from the LISTING size
//   before any download is attempted, so an oversized object is never
//   buffered in memory.
// - Retention is report-only unless --apply-retention is passed. Deletion
//   candidates are restricted to valid millisecond or legacy-second backup ids
//   that actually contain a manifest, so unrelated folders under a shared
//   prefix are never touched, and the backup written by the current run is
//   never a deletion candidate.
// - Every object is hashed (SHA-256, plaintext) into the manifest before
//   upload, so a restore can verify what it puts back.

import type { BackupConfig } from "./config.ts";
import type { S3Client } from "./s3.ts";
import type { SupabaseStorageClient } from "./supabase.ts";
import {
  buildManifest,
  serializeManifest,
  sha256Hex,
  type ManifestBucket,
  type ManifestObject,
} from "./manifest.ts";
import { encryptBuffer } from "./crypto.ts";
import {
  backupIdFromKey,
  backupRoot,
  formatBackupId,
  isValidBackupId,
  manifestKey,
  normalizePrefix,
  objectKey,
} from "./layout.ts";
import { planRetention } from "./retention.ts";

export interface BackupDeps {
  supabase: SupabaseStorageClient;
  s3: S3Client;
  now?: () => Date;
  log?: (message: string) => void;
}

export interface BucketSummary {
  id: string;
  objects: number;
  bytes: number;
}

export interface BackupResult {
  backupId: string;
  dryRun: boolean;
  encrypted: boolean;
  buckets: BucketSummary[];
  totalObjects: number;
  totalBytes: number;
  retention?: { keep: string[]; remove: string[]; deleted: string[] };
}

export async function runBackup(config: BackupConfig, deps: BackupDeps): Promise<BackupResult> {
  const log = deps.log ?? ((message: string) => console.log(message));
  const now = deps.now ?? (() => new Date());
  const startedAt = now();
  const backupId = formatBackupId(startedAt);
  const passphrase = config.encryptionPassphrase;
  const encrypted = passphrase !== undefined;
  const prefix = config.s3.prefix;

  if (!encrypted && !config.allowUnencrypted) {
    throw new Error(
      "refusing to create an unencrypted backup: set BACKUP_ENCRYPTION_PASSPHRASE " +
        "or pass --allow-unencrypted explicitly",
    );
  }

  // 1. Decide which buckets to back up (default: all of them).
  const allBuckets = await deps.supabase.listBuckets();
  let targets = allBuckets;
  if (config.buckets && config.buckets.length > 0) {
    const wanted = new Set(config.buckets);
    targets = allBuckets.filter((b) => wanted.has(b.id));
    const found = new Set(targets.map((b) => b.id));
    for (const id of config.buckets) {
      if (!found.has(id)) {
        log(`warning: requested bucket "${id}" does not exist at the source; skipping it`);
      }
    }
  }
  if (targets.length === 0) {
    throw new Error("no buckets to back up (source has no buckets matching the request)");
  }

  // 2. Dry-run: inventory only, upload nothing.
  if (config.dryRun) {
    const buckets: BucketSummary[] = [];
    for (const bucket of targets) {
      const objects = await deps.supabase.listAllObjects(bucket.id);
      const bytes = objects.reduce((sum, o) => sum + o.size, 0);
      buckets.push({ id: bucket.id, objects: objects.length, bytes });
      log(`bucket ${bucket.id}: ${objects.length} object(s), ${bytes} bytes`);
    }
    const totalObjects = buckets.reduce((sum, b) => sum + b.objects, 0);
    const totalBytes = buckets.reduce((sum, b) => sum + b.bytes, 0);
    log(`dry-run: ${targets.length} bucket(s), ${totalObjects} object(s), ${totalBytes} bytes; nothing uploaded`);
    return { backupId, dryRun: true, encrypted, buckets, totalObjects, totalBytes };
  }

  // 3. Collision guard: millisecond ids make same-second collisions
  //    unlikely, but never write into an existing backup prefix — fail
  //    loudly instead of mixing two runs under one id.
  const existingPrefix = await deps.s3.listObjects(backupRoot(prefix, backupId) + "/");
  if (existingPrefix.objects.length > 0) {
    throw new Error(
      `backup id ${backupId} already exists at the destination ` +
        `(${existingPrefix.objects.length} key(s) under ${backupRoot(prefix, backupId)}/); ` +
        `refusing to overwrite it — wait a moment and retry`,
    );
  }

  // 4. Download, hash, optionally encrypt, and upload every object.
  const manifestBuckets: ManifestBucket[] = [];
  const buckets: BucketSummary[] = [];
  for (const bucket of targets) {
    const objects = await deps.supabase.listAllObjects(bucket.id);
    const entries: ManifestObject[] = [];
    let bytes = 0;
    for (const obj of objects) {
      // Preflight against the LISTED size so an oversized object is refused
      // before it is ever buffered in memory.
      if (obj.size > config.maxObjectBytes) {
        throw new Error(
          `object ${bucket.id}/${obj.key} is listed as ${obj.size} bytes, above the ` +
            `${config.maxObjectBytes}-byte per-object limit (BACKUP_MAX_OBJECT_BYTES); ` +
            `refusing before download`,
        );
      }
      const data = await deps.supabase.download(bucket.id, obj.key);
      if (data.length > config.maxObjectBytes) {
        throw new Error(
          `object ${bucket.id}/${obj.key} downloaded as ${data.length} bytes, above the ` +
            `${config.maxObjectBytes}-byte per-object limit (listed size was ${obj.size})`,
        );
      }
      const hash = sha256Hex(data);
      entries.push({
        key: obj.key,
        size: data.length,
        sha256: hash,
        contentType: obj.contentType,
        lastModified: obj.lastModified,
      });
      const payload = encrypted ? encryptBuffer(data, passphrase!) : data;
      await deps.s3.putObject(
        objectKey(prefix, backupId, bucket.id, obj.key, encrypted),
        payload,
        obj.contentType ?? "application/octet-stream",
      );
      bytes += data.length;
      log(`backed up ${bucket.id}/${obj.key} (${data.length} bytes, sha256 ${hash.slice(0, 12)}…)`);
    }
    manifestBuckets.push({ id: bucket.id, public: bucket.public, objects: entries });
    buckets.push({ id: bucket.id, objects: entries.length, bytes });
  }

  // 5. Manifest last: it is the commit record for the backup.
  const manifest = buildManifest({
    backupId,
    createdAt: startedAt.toISOString(),
    supabaseUrl: config.supabaseUrl,
    encrypted,
    buckets: manifestBuckets,
  });
  const manifestText = serializeManifest(manifest);
  const manifestPayload = encrypted
    ? encryptBuffer(Buffer.from(manifestText, "utf8"), passphrase!)
    : Buffer.from(manifestText, "utf8");
  await deps.s3.putObject(manifestKey(prefix, backupId, encrypted), manifestPayload, "application/json");
  log(`manifest written: ${manifestKey(prefix, backupId, encrypted)}`);

  const totalObjects = buckets.reduce((sum, b) => sum + b.objects, 0);
  const totalBytes = buckets.reduce((sum, b) => sum + b.bytes, 0);

  // 6. Retention: plan always, delete only when explicitly applied.
  let retention: BackupResult["retention"];
  if (config.retentionKeep !== undefined) {
    const listing = await deps.s3.listObjects(normalizePrefix(prefix) + "/");
    const keysByBackup = new Map<string, string[]>();
    let ignoredKeys = 0;
    for (const { key } of listing.objects) {
      const id = backupIdFromKey(prefix, key);
      // Only timestamped backup ids are ever deletion candidates; anything
      // else under a shared prefix (notes, other tools' folders) is ignored.
      if (!id || !isValidBackupId(id)) {
        ignoredKeys++;
        continue;
      }
      const arr = keysByBackup.get(id) ?? [];
      arr.push(key);
      keysByBackup.set(id, arr);
    }
    // A candidate must also be a complete backup: it has a manifest.
    const candidateIds = [...keysByBackup.keys()].filter((id) => {
      const root = backupRoot(prefix, id) + "/";
      const keys = keysByBackup.get(id)!;
      return keys.includes(`${root}manifest.json`) || keys.includes(`${root}manifest.json.enc`);
    });
    if (ignoredKeys > 0) {
      log(`retention: ignoring ${ignoredKeys} key(s) under the prefix that are not timestamped backups`);
    }
    const plan = planRetention(candidateIds, config.retentionKeep);
    // The backup just written is never a deletion candidate, even with keep=0.
    const removable = plan.remove.filter((id) => id !== backupId);
    const deleted: string[] = [];
    if (config.applyRetention && removable.length > 0) {
      const keysToDelete = removable.flatMap((id) => keysByBackup.get(id) ?? []);
      await deps.s3.deleteObjects(keysToDelete);
      deleted.push(...removable);
      log(`retention: deleted ${removable.length} old backup(s): ${removable.join(", ")}`);
    } else if (removable.length > 0) {
      log(
        `retention: ${removable.length} backup(s) older than the keep count ` +
          `(${removable.join(", ")}); rerun with --apply-retention to delete them`,
      );
    } else {
      log(
        `retention: all ${candidateIds.length} backup(s) within the keep count of ${config.retentionKeep}`,
      );
    }
    retention = { keep: plan.keep, remove: removable, deleted };
  }

  log(
    `backup ${backupId} complete: ${targets.length} bucket(s), ${totalObjects} object(s), ` +
      `${totalBytes} bytes${encrypted ? " (encrypted)" : ""}`,
  );
  return { backupId, dryRun: false, encrypted, buckets, totalObjects, totalBytes, retention };
}
