// Restore orchestration: S3-compatible destination -> verify -> Supabase Storage.
//
// Safety model (the reason this file exists):
// - Dry-run is the DEFAULT: without --apply nothing is uploaded, created or
//   deleted; the plan is only printed. Payload bodies are not even downloaded
//   during a dry-run.
// - Existing objects are never overwritten unless --overwrite is passed
//   explicitly (and --overwrite requires --apply). Without it, existing keys
//   are skipped, even when their content differs.
// - PREFLIGHT BEFORE THE FIRST WRITE: in an apply run, every selected payload
//   is downloaded, decrypted (when encrypted) and verified against the
//   manifest SHA-256 and size, and staged to a temporary directory, BEFORE
//   anything is written to the destination. A corrupt or tampered backup
//   therefore aborts with zero destination changes. Missing buckets are
//   created only after preflight succeeds.
// - A backup with objects missing at the destination aborts upfront instead
//   of producing a silently partial restore.
// - Restore never deletes destination objects that are not in the manifest.
//
// Residual risk, stated honestly: if an I/O error occurs during the UPLOAD
// phase itself (after preflight passed), the restore can be left partial.
// Rerunning is safe and idempotent: already-restored keys are skipped unless
// --overwrite is passed; every key selected for writing is verified again.
//
// Scope: this restores bucket data (and optionally recreates missing buckets
// with their public flag). It does NOT restore Storage RLS policies; see
// STORAGE_BACKUP_RESTORE.md for the policy restoration steps.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RestoreConfig } from "./config.ts";
import type { S3Client } from "./s3.ts";
import type { SupabaseStorageClient } from "./supabase.ts";
import { parseManifest, sha256Hex } from "./manifest.ts";
import { decryptBuffer } from "./crypto.ts";
import {
  backupRoot,
  compareBackupIds,
  isValidBackupId,
  normalizePrefix,
  objectKey,
} from "./layout.ts";

export interface RestoreDeps {
  supabase: SupabaseStorageClient;
  s3: S3Client;
  log?: (message: string) => void;
}

export type RestoreAction =
  | "upload" // key absent at destination -> will be created
  | "overwrite" // key exists and --overwrite was passed -> will be replaced
  | "skip-existing" // key exists and no --overwrite -> left untouched
  | "missing-remote" // manifest lists it but the backup store lacks it
  | "bucket-missing"; // destination bucket does not exist (created after preflight when allowed)

export interface RestorePlanEntry {
  bucket: string;
  key: string;
  size: number;
  sha256: string;
  contentType?: string;
  action: RestoreAction;
  remoteKey: string;
}

export interface RestoreResult {
  backupId: string;
  dryRun: boolean;
  plan: RestorePlanEntry[];
  uploaded: number;
  skipped: number;
  createdBuckets: string[];
}

async function resolveLatestBackupId(s3: S3Client, prefix: string): Promise<string> {
  const root = normalizePrefix(prefix) + "/";
  const listing = await s3.listObjects(root, { delimiter: "/" });
  const ids = listing.commonPrefixes
    .map((p) => p.slice(root.length).replace(/\/+$/, ""))
    // Ignore unrelated folders under a shared prefix: only real backup ids
    // (new millisecond or legacy second precision) are candidates.
    .filter((id) => isValidBackupId(id))
    .sort(compareBackupIds);
  if (ids.length === 0) {
    throw new Error(`no backups found under destination prefix "${root}"`);
  }
  return ids[ids.length - 1];
}

export async function runRestore(config: RestoreConfig, deps: RestoreDeps): Promise<RestoreResult> {
  const log = deps.log ?? ((message: string) => console.log(message));
  const prefix = config.s3.prefix;

  // 1. Which backup? Default: the newest one under the prefix.
  if (config.backupId && !isValidBackupId(config.backupId)) {
    throw new Error(
      `invalid backup id "${config.backupId}": expected YYYYMMDDTHHMMSS.mmmZ ` +
        `(or legacy YYYYMMDDTHHMMSSZ)`,
    );
  }
  const backupId = config.backupId ?? (await resolveLatestBackupId(deps.s3, prefix));
  if (!config.backupId) log(`resolved latest backup: ${backupId}`);

  // 2. Inventory the backup at the destination.
  const root = backupRoot(prefix, backupId) + "/";
  const listing = await deps.s3.listObjects(root);
  const remoteKeys = new Set(listing.objects.map((o) => o.key));

  // 3. Manifest (encrypted backups keep it at manifest.json.enc).
  const encKey = `${root}manifest.json.enc`;
  const plainKey = `${root}manifest.json`;
  let manifestRaw: Buffer;
  let manifestEncrypted = false;
  if (remoteKeys.has(encKey)) {
    manifestRaw = await deps.s3.getObject(encKey);
    manifestEncrypted = true;
  } else if (remoteKeys.has(plainKey)) {
    manifestRaw = await deps.s3.getObject(plainKey);
  } else {
    throw new Error(`backup ${backupId} has no manifest at ${plainKey} (or ${encKey})`);
  }
  let manifestText: string;
  if (manifestEncrypted) {
    if (!config.encryptionPassphrase) {
      throw new Error(
        `backup ${backupId} is encrypted; set BACKUP_ENCRYPTION_PASSPHRASE to restore it`,
      );
    }
    manifestText = decryptBuffer(manifestRaw, config.encryptionPassphrase).toString("utf8");
  } else {
    manifestText = manifestRaw.toString("utf8");
  }
  const manifest = parseManifest(manifestText);
  const encrypted = manifest.encryption.algorithm === "aes-256-gcm";
  if (encrypted && !config.encryptionPassphrase) {
    throw new Error(
      `backup ${backupId} is encrypted; set BACKUP_ENCRYPTION_PASSPHRASE to restore it`,
    );
  }

  // 4. Build the plan against the current destination state. No writes here.
  const destBuckets = await deps.supabase.listBuckets();
  const destBucketIds = new Set(destBuckets.map((b) => b.id));
  const targets = manifest.buckets.filter(
    (b) => !config.buckets || config.buckets.length === 0 || config.buckets.includes(b.id),
  );
  if (targets.length === 0) {
    throw new Error("no buckets in the manifest match the requested --buckets filter");
  }
  const plan: RestorePlanEntry[] = [];
  const missingBucketIds: string[] = [];
  for (const bucket of targets) {
    const bucketMissing = !destBucketIds.has(bucket.id);
    if (bucketMissing) missingBucketIds.push(bucket.id);
    const existing = bucketMissing ? [] : await deps.supabase.listAllObjects(bucket.id);
    const existingKeys = new Set(existing.map((o) => o.key));
    for (const obj of bucket.objects) {
      const remoteKey = objectKey(prefix, backupId, bucket.id, obj.key, encrypted);
      let action: RestoreAction;
      if (!remoteKeys.has(remoteKey)) {
        action = "missing-remote";
      } else if (bucketMissing) {
        action = "bucket-missing";
      } else if (existingKeys.has(obj.key)) {
        action = config.overwrite ? "overwrite" : "skip-existing";
      } else {
        action = "upload";
      }
      plan.push({
        bucket: bucket.id,
        key: obj.key,
        size: obj.size,
        sha256: obj.sha256,
        contentType: obj.contentType,
        action,
        remoteKey,
      });
    }
    if (bucketMissing) {
      const manifestBucket = bucket;
      log(
        config.createMissingBuckets
          ? `bucket ${manifestBucket.id} is missing at the destination; it will be created after preflight (public=${manifestBucket.public})`
          : `bucket ${manifestBucket.id} does not exist at the destination; rerun with --create-missing-buckets to create it`,
      );
    }
  }

  // 5. Dry-run (the default): print the plan, change nothing, download no bodies.
  if (!config.apply) {
    for (const entry of plan) {
      log(`${entry.action.padEnd(15)} ${entry.bucket}/${entry.key} (${entry.size} bytes)`);
    }
    const counts = countActions(plan);
    log(
      `dry-run restore of backup ${backupId}: ${describeCounts(counts)}; ` +
        `nothing was uploaded (rerun with --apply to make changes)`,
    );
    return {
      backupId,
      dryRun: true,
      plan,
      uploaded: 0,
      // Count only entries that would actually be skipped, not the whole plan.
      skipped: plan.filter((p) => p.action === "skip-existing").length,
      createdBuckets: [],
    };
  }

  // 6. Apply, phase 1: refuse upfront when the backup is incomplete or the
  //    destination is missing buckets we are not allowed to create.
  const missingRemote = plan.filter((p) => p.action === "missing-remote");
  if (missingRemote.length > 0) {
    throw new Error(
      `backup ${backupId} is incomplete: ${missingRemote.length} object(s) listed in the ` +
        `manifest are missing at the destination (first: ${missingRemote[0].bucket}/${missingRemote[0].key}); ` +
        `refusing a partial restore`,
    );
  }
  if (missingBucketIds.length > 0 && !config.createMissingBuckets) {
    throw new Error(
      `destination is missing bucket(s) ${missingBucketIds.join(", ")}; rerun with ` +
        `--create-missing-buckets to create them with the manifest's public flags`,
    );
  }

  // 7. Apply, phase 2: PREFLIGHT. Download, decrypt and verify every payload
  //    that would be written, staging the verified plaintext to a temp dir.
  //    Nothing at the destination has been modified at this point.
  const toWriteIndices = new Set<number>();
  plan.forEach((p, i) => {
    if (p.action === "upload" || p.action === "overwrite" || p.action === "bucket-missing") {
      toWriteIndices.add(i);
    }
  });
  const stagingDir = mkdtempSync(join(tmpdir(), "supabase-storage-restore-"));
  const staged = new Map<number, string>(); // plan index -> staged file path
  try {
    for (let i = 0; i < plan.length; i++) {
      const entry = plan[i];
      if (!toWriteIndices.has(i)) continue;
      if (entry.size > config.maxObjectBytes) {
        throw new Error(
          `object ${entry.bucket}/${entry.key} is listed in the manifest as ${entry.size} bytes, ` +
            `above the ${config.maxObjectBytes}-byte per-object limit (BACKUP_MAX_OBJECT_BYTES); ` +
            `refusing before download`,
        );
      }
      const payload = await deps.s3.getObject(entry.remoteKey);
      const plain = encrypted ? decryptBuffer(payload, config.encryptionPassphrase!) : payload;
      const hash = sha256Hex(plain);
      if (hash !== entry.sha256 || plain.length !== entry.size) {
        throw new Error(
          `verification failed for ${entry.bucket}/${entry.key}: manifest says ` +
            `sha256=${entry.sha256} size=${entry.size}, got sha256=${hash} size=${plain.length}; ` +
            `aborting before anything is written to the destination`,
        );
      }
      const stagedPath = join(stagingDir, `${String(i).padStart(6, "0")}.bin`);
      writeFileSync(stagedPath, plain);
      staged.set(i, stagedPath);
      log(`preflight verified ${entry.bucket}/${entry.key} (${plain.length} bytes)`);
    }

    // 8. Apply, phase 3: create missing buckets (only now, after every
    //    payload verified) and upload the staged, verified bytes.
    const createdBuckets: string[] = [];
    for (const bucket of targets) {
      if (!missingBucketIds.includes(bucket.id)) continue;
      await deps.supabase.createBucket(bucket.id, bucket.public);
      createdBuckets.push(bucket.id);
      log(
        `created missing bucket ${bucket.id} (public=${bucket.public}); note: Storage RLS ` +
          `policies are NOT restored by this tool - re-apply them from supabase/migrations`,
      );
    }

    let uploaded = 0;
    let skipped = 0;
    for (let i = 0; i < plan.length; i++) {
      const entry = plan[i];
      if (entry.action === "skip-existing") {
        skipped++;
        log(`skip (exists, no --overwrite): ${entry.bucket}/${entry.key}`);
        continue;
      }
      const stagedPath = staged.get(i);
      if (!stagedPath) continue; // missing-remote entries already threw above
      const plain = readFileSync(stagedPath);
      // upsert only for explicit overwrites; plain uploads fail on a race with
      // a concurrently created key instead of clobbering it.
      await deps.supabase.upload(
        entry.bucket,
        entry.key,
        plain,
        entry.contentType ?? "application/octet-stream",
        entry.action === "overwrite",
      );
      uploaded++;
      log(
        `${entry.action === "overwrite" ? "overwrote" : "restored"} ${entry.bucket}/${entry.key} ` +
          `(${plain.length} bytes, verified)`,
      );
    }
    log(
      `restore of backup ${backupId} complete: ${uploaded} uploaded, ${skipped} skipped` +
        (createdBuckets.length > 0 ? `, created buckets: ${createdBuckets.join(", ")}` : ""),
    );
    return { backupId, dryRun: false, plan, uploaded, skipped, createdBuckets };
  } finally {
    rmSync(stagingDir, { recursive: true, force: true });
  }
}

function countActions(plan: RestorePlanEntry[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const entry of plan) counts[entry.action] = (counts[entry.action] ?? 0) + 1;
  return counts;
}

function describeCounts(counts: Record<string, number>): string {
  const parts = Object.entries(counts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([action, n]) => `${n} ${action}`);
  return parts.length > 0 ? parts.join(", ") : "nothing to do";
}
