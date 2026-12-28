// Configuration: environment variables + CLI flags for backup and restore.
//
// Required environment (both commands):
//   SUPABASE_URL                  project URL, e.g. https://xyz.supabase.co
//   SUPABASE_SERVICE_ROLE_KEY     service role key (full storage access)
//   BACKUP_S3_ENDPOINT            S3-compatible endpoint, e.g. https://s3.us-east-1.amazonaws.com
//   BACKUP_S3_REGION              signing region, e.g. us-east-1 / auto
//   BACKUP_S3_BUCKET              destination bucket name
//   BACKUP_S3_ACCESS_KEY_ID       destination access key
//   BACKUP_S3_SECRET_ACCESS_KEY   destination secret key
//
// Optional environment:
//   BACKUP_S3_SESSION_TOKEN       temporary credentials session token
//   BACKUP_S3_PREFIX              key prefix, default "supabase-storage-backups"
//   BACKUP_ENCRYPTION_PASSPHRASE  enables client-side AES-256-GCM encryption;
//                                  backups refuse to run unencrypted unless
//                                  --allow-unencrypted is passed explicitly
//   BACKUP_RETENTION_KEEP         default keep count for retention planning
//   BACKUP_MAX_OBJECT_BYTES       per-object size limit, default 536870912 (512 MiB)

import type { S3Settings } from "./s3.ts";
import { isValidBackupId, normalizePrefix } from "./layout.ts";

export const DEFAULT_PREFIX = "supabase-storage-backups";
export const DEFAULT_MAX_OBJECT_BYTES = 512 * 1024 * 1024;

export interface BackupConfig {
  supabaseUrl: string;
  serviceRoleKey: string;
  s3: S3Settings;
  /** Bucket ids to back up; undefined means every bucket. */
  buckets?: string[];
  encryptionPassphrase?: string;
  /** Explicit opt-in to unencrypted backups when no passphrase is set. */
  allowUnencrypted: boolean;
  retentionKeep?: number;
  /** Actually delete old backups; without this retention is report-only. */
  applyRetention: boolean;
  /** List and report only; upload nothing. */
  dryRun: boolean;
  /** Per-object size limit, checked against the listing BEFORE download. */
  maxObjectBytes: number;
}

export interface RestoreConfig {
  supabaseUrl: string;
  serviceRoleKey: string;
  s3: S3Settings;
  buckets?: string[];
  /** Backup id to restore; undefined resolves the newest backup. */
  backupId?: string;
  encryptionPassphrase?: string;
  /** Actually upload; without this the restore is a dry-run (the default). */
  apply: boolean;
  /** Allow replacing existing objects; requires apply. Destructive. */
  overwrite: boolean;
  /** Create buckets that are missing at the destination. */
  createMissingBuckets: boolean;
  /** Per-object size limit, checked against the manifest BEFORE download. */
  maxObjectBytes: number;
}

/** Thrown when configuration is missing or contradictory; message lists every problem. */
export class ConfigError extends Error {}

interface ParsedArgs {
  values: Map<string, string>;
  flags: Set<string>;
}

/**
 * Parse --key=value, --key value and --flag forms. Names in booleanFlags are
 * always treated as flags and never consume the following argument, so
 * `--dry-run some-positional` still enables dry-run.
 */
export function parseArgs(argv: string[], booleanFlags: Set<string> = new Set()): ParsedArgs {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const eq = arg.indexOf("=");
    if (eq !== -1) {
      const name = arg.slice(2, eq);
      if (booleanFlags.has(name)) flags.add(name);
      else values.set(name, arg.slice(eq + 1));
    } else {
      const name = arg.slice(2);
      if (booleanFlags.has(name)) {
        flags.add(name);
        continue;
      }
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        values.set(name, next);
        i++;
      } else {
        flags.add(name);
      }
    }
  }
  return { values, flags };
}

/** Flags that never take a value, for backup and restore respectively. */
const BACKUP_BOOLEAN_FLAGS = new Set([
  "dry-run",
  "apply-retention",
  "allow-unencrypted",
  "help",
]);
const RESTORE_BOOLEAN_FLAGS = new Set([
  "apply",
  "overwrite",
  "create-missing-buckets",
  "help",
]);

function requireEnv(env: Record<string, string | undefined>, names: string[]): string[] {
  const missing: string[] = [];
  for (const name of names) {
    if (!env[name] || env[name]!.trim() === "") missing.push(name);
  }
  return missing;
}

/**
 * Validate the S3 endpoint. Path-style SigV4 signing covers only
 * /<bucket>/<key>, so an endpoint with a path component would produce a
 * request URL whose path is not the signed path (SignatureDoesNotMatch on
 * every call). Reject such endpoints here instead of failing mysteriously
 * at runtime; the S3Client constructor repeats the check as defense in depth.
 */
function validateEndpoint(raw: string, problems: string[]): void {
  if (!raw) return; // absence is already reported by requireEnv
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    problems.push(`BACKUP_S3_ENDPOINT is not a valid URL: "${raw}"`);
    return;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    problems.push(`BACKUP_S3_ENDPOINT must use http(s), got "${url.protocol}//..."`);
  }
  if (url.pathname !== "/" && url.pathname !== "") {
    problems.push(
      `BACKUP_S3_ENDPOINT must not contain a path component (got "${url.pathname}"): ` +
        `signing covers only /<bucket>/<key>, so path endpoints would produce unsigned-url ` +
        `mismatches. Use a host-only endpoint such as https://s3.us-east-1.amazonaws.com`,
    );
  }
  if (url.search || url.hash) {
    problems.push("BACKUP_S3_ENDPOINT must not contain a query string or fragment");
  }
  if (url.username || url.password) {
    problems.push("BACKUP_S3_ENDPOINT must not contain embedded credentials");
  }
}

function loadS3Settings(
  env: Record<string, string | undefined>,
  args: ParsedArgs,
  problems: string[],
): S3Settings {
  const missing = requireEnv(env, [
    "BACKUP_S3_ENDPOINT",
    "BACKUP_S3_REGION",
    "BACKUP_S3_BUCKET",
    "BACKUP_S3_ACCESS_KEY_ID",
    "BACKUP_S3_SECRET_ACCESS_KEY",
  ]);
  problems.push(...missing);
  validateEndpoint(env.BACKUP_S3_ENDPOINT ?? "", problems);
  const prefix = args.values.get("prefix") ?? env.BACKUP_S3_PREFIX ?? DEFAULT_PREFIX;
  return {
    endpoint: env.BACKUP_S3_ENDPOINT ?? "",
    region: env.BACKUP_S3_REGION ?? "",
    bucket: env.BACKUP_S3_BUCKET ?? "",
    accessKeyId: env.BACKUP_S3_ACCESS_KEY_ID ?? "",
    secretAccessKey: env.BACKUP_S3_SECRET_ACCESS_KEY ?? "",
    sessionToken: env.BACKUP_S3_SESSION_TOKEN || undefined,
    prefix: normalizePrefix(prefix),
  };
}

function loadCommon(
  env: Record<string, string | undefined>,
  args: ParsedArgs,
): { supabaseUrl: string; serviceRoleKey: string; s3: S3Settings; buckets?: string[]; problems: string[] } {
  const problems = requireEnv(env, ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]);
  const s3 = loadS3Settings(env, args, problems);
  const bucketsRaw = args.values.get("buckets");
  const buckets = bucketsRaw
    ? bucketsRaw.split(",").map((b) => b.trim()).filter((b) => b.length > 0)
    : undefined;
  return {
    supabaseUrl: (env.SUPABASE_URL ?? "").replace(/\/+$/, ""),
    serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY ?? "",
    s3,
    buckets,
    problems,
  };
}

function parseKeep(raw: string | undefined, problems: string[]): number | undefined {
  if (raw === undefined || raw === "") return undefined;
  const keep = Number(raw);
  if (!Number.isInteger(keep) || keep < 0) {
    problems.push(`retention keep count must be a non-negative integer, got "${raw}"`);
    return undefined;
  }
  return keep;
}

function parseMaxObjectBytes(
  raw: string | undefined,
  problems: string[],
): number {
  if (raw === undefined || raw === "") return DEFAULT_MAX_OBJECT_BYTES;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    problems.push(`max object bytes must be a positive integer, got "${raw}"`);
    return DEFAULT_MAX_OBJECT_BYTES;
  }
  return value;
}

function failIfProblems(problems: string[]): void {
  if (problems.length > 0) {
    throw new ConfigError(
      "missing or invalid configuration:\n" +
        problems.map((p) => `  - ${p}`).join("\n") +
        "\n\nSee STORAGE_BACKUP_RESTORE.md for the required credentials.",
    );
  }
}

export function loadBackupConfig(
  env: Record<string, string | undefined>,
  argv: string[],
): BackupConfig {
  const args = parseArgs(argv, BACKUP_BOOLEAN_FLAGS);
  const common = loadCommon(env, args);
  const problems = [...common.problems];
  const retentionKeep = parseKeep(
    args.values.get("keep") ?? env.BACKUP_RETENTION_KEEP,
    problems,
  );
  const maxObjectBytes = parseMaxObjectBytes(
    args.values.get("max-object-bytes") ?? env.BACKUP_MAX_OBJECT_BYTES,
    problems,
  );
  const encryptionPassphrase = env.BACKUP_ENCRYPTION_PASSPHRASE || undefined;
  const allowUnencrypted = args.flags.has("allow-unencrypted");
  if (!encryptionPassphrase && !allowUnencrypted) {
    problems.push(
      "BACKUP_ENCRYPTION_PASSPHRASE is not set; refusing to create an unencrypted backup. " +
        "Set BACKUP_ENCRYPTION_PASSPHRASE, or pass --allow-unencrypted to explicitly opt out " +
        "(not recommended; see STORAGE_BACKUP_RESTORE.md).",
    );
  }
  failIfProblems(problems);
  return {
    supabaseUrl: common.supabaseUrl,
    serviceRoleKey: common.serviceRoleKey,
    s3: common.s3,
    buckets: common.buckets,
    encryptionPassphrase,
    allowUnencrypted,
    retentionKeep,
    applyRetention: args.flags.has("apply-retention"),
    dryRun: args.flags.has("dry-run"),
    maxObjectBytes,
  };
}

export function loadRestoreConfig(
  env: Record<string, string | undefined>,
  argv: string[],
): RestoreConfig {
  const args = parseArgs(argv, RESTORE_BOOLEAN_FLAGS);
  const common = loadCommon(env, args);
  const problems = [...common.problems];
  const apply = args.flags.has("apply");
  const overwrite = args.flags.has("overwrite");
  if (overwrite && !apply) {
    problems.push("--overwrite requires --apply (a dry-run never modifies anything)");
  }
  const maxObjectBytes = parseMaxObjectBytes(
    args.values.get("max-object-bytes") ?? env.BACKUP_MAX_OBJECT_BYTES,
    problems,
  );
  const backupId = args.values.get("backup") || undefined;
  if (backupId && !isValidBackupId(backupId)) {
    problems.push(
      `--backup must be a valid backup id (YYYYMMDDTHHMMSS.mmmZ, or legacy ` +
        `YYYYMMDDTHHMMSSZ), got "${backupId}"`,
    );
  }
  failIfProblems(problems);
  return {
    supabaseUrl: common.supabaseUrl,
    serviceRoleKey: common.serviceRoleKey,
    s3: common.s3,
    buckets: common.buckets,
    backupId,
    encryptionPassphrase: env.BACKUP_ENCRYPTION_PASSPHRASE || undefined,
    apply,
    overwrite,
    createMissingBuckets: args.flags.has("create-missing-buckets"),
    maxObjectBytes,
  };
}
