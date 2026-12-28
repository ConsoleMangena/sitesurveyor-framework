// Backup preflight doctor: redaction-safe configuration and connectivity
// checks for the Supabase Storage -> S3-compatible backup tool.
//
// Usage:
//   node scripts/supabase-storage-backup/doctor.ts [--live]
//   npm run storage:doctor -- [--live]
//
// Modes:
//   Offline (default)   validate Node version, required environment
//                       variables, URL/endpoint shape and whether
//                       encryption is configured. Prints variable NAMES
//                       only, never values. No network calls.
//   --live              additionally perform READ-ONLY checks against the
//                       real services: Supabase `listBuckets` and a single
//                       bounded S3 ListObjectsV2 page under the backup
//                       prefix (max-keys=1000, at most one request;
//                       continuation tokens are never followed). It NEVER
//                       uploads, downloads payloads, deletes, creates
//                       buckets or restores anything.
//
// Redaction: every message that could contain data returned by a remote
// service is passed through redactSecrets, which replaces the values of
// SUPABASE_SERVICE_ROLE_KEY, BACKUP_S3_ACCESS_KEY_ID,
// BACKUP_S3_SECRET_ACCESS_KEY, BACKUP_S3_SESSION_TOKEN and
// BACKUP_ENCRYPTION_PASSPHRASE (raw and URL-encoded forms) with "***".
// Offline messages name environment variables only.
//
// Exit codes: 0 = no failing check, 1 = at least one failing check,
// 2 = usage error. `fetch` is injectable through the clients, so the
// tests in test/doctor.test.ts run entirely against in-memory fakes.

import { pathToFileURL } from "node:url";

import { DEFAULT_PREFIX, parseArgs } from "./lib/config.ts";
import {
  compareBackupIds,
  isValidBackupId,
  normalizePrefix,
} from "./lib/layout.ts";
import { S3Client, type ListOptions, type ListResult } from "./lib/s3.ts";
import { SupabaseStorageClient, type BucketInfo } from "./lib/supabase.ts";

const USAGE = `Storage backup preflight doctor (redaction-safe).

Usage: node scripts/supabase-storage-backup/doctor.ts [flags]

Flags:
  --live    also run READ-ONLY live checks: Supabase listBuckets and one
            bounded S3 ListObjectsV2 page under the backup prefix
            (max-keys=1000, single request, no pagination). Never uploads,
            deletes, creates buckets or restores.
  --help    show this help

Offline checks (always run): Node version, required environment variables,
SUPABASE_URL and BACKUP_S3_ENDPOINT shape (host-only http(s)), and whether
BACKUP_ENCRYPTION_PASSPHRASE is configured. Variable names are printed,
never values.

Exit codes: 0 = no failing check, 1 = at least one failure, 2 = usage error.`;

/** Environment variables that must be present for any backup or restore. */
export const REQUIRED_ENV_VARS = [
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "BACKUP_S3_ENDPOINT",
  "BACKUP_S3_REGION",
  "BACKUP_S3_BUCKET",
  "BACKUP_S3_ACCESS_KEY_ID",
  "BACKUP_S3_SECRET_ACCESS_KEY",
] as const;

/** Environment variables whose VALUES must never appear in output. */
export const SECRET_ENV_VARS = [
  "SUPABASE_SERVICE_ROLE_KEY",
  "BACKUP_S3_ACCESS_KEY_ID",
  "BACKUP_S3_SECRET_ACCESS_KEY",
  "BACKUP_S3_SESSION_TOKEN",
  "BACKUP_ENCRYPTION_PASSPHRASE",
] as const;

export type CheckStatus = "pass" | "warn" | "fail";

export interface CheckResult {
  id: string;
  status: CheckStatus;
  message: string;
}

export interface DoctorReport {
  checks: CheckResult[];
  /** True when no check failed. */
  ok: boolean;
  /** Set when --live was requested but live checks were skipped. */
  liveSkipped?: string;
}

/** Minimal read surface of the Supabase client the live doctor uses. */
export interface SupabaseReadClient {
  listBuckets(): Promise<BucketInfo[]>;
}

/** Minimal read surface of the S3 client the live doctor uses. */
export interface S3ReadClient {
  listObjects(prefix: string, options?: ListOptions): Promise<ListResult>;
}

/**
 * Bounded live listing: the doctor requests exactly one ListObjectsV2 page
 * of at most DOCTOR_LIST_MAX_KEYS entries and never follows continuation
 * tokens (DOCTOR_LIST_MAX_PAGES = 1), so preflight cost stays bounded no
 * matter how large the backup history grows.
 */
export const DOCTOR_LIST_MAX_KEYS = 1000;
export const DOCTOR_LIST_MAX_PAGES = 1;

export interface LiveDeps {
  supabase: SupabaseReadClient;
  s3: S3ReadClient;
}

/**
 * Replace every occurrence of a secret value (raw and URL-encoded) with
 * "***". Applied to any text that could echo remote-service responses.
 */
export function redactSecrets(
  text: string,
  env: Record<string, string | undefined>,
): string {
  let out = text;
  for (const name of SECRET_ENV_VARS) {
    const value = env[name];
    if (!value) continue;
    for (const form of new Set([value, encodeURIComponent(value)])) {
      if (form.length > 0) out = out.split(form).join("***");
    }
  }
  return out;
}

/**
 * Node >= 22.18 (and >= 23.6, and everything >= 24) runs .ts files with
 * built-in type stripping; CI pins 22.24.0. Older Node cannot run this
 * tool at all, so the doctor reports it as a failure.
 */
export function checkNodeVersion(version: string): CheckResult {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!match) {
    return {
      id: "node-version",
      status: "fail",
      message: `cannot parse Node version "${version}"`,
    };
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const supported =
    major >= 24 || (major === 23 && minor >= 6) || (major === 22 && minor >= 18);
  if (supported) {
    return {
      id: "node-version",
      status: "pass",
      message: `Node ${version} supports built-in TypeScript type stripping`,
    };
  }
  return {
    id: "node-version",
    status: "fail",
    message:
      `Node ${version} is too old: this tool needs Node >= 22.18 (or >= 23.6) ` +
      `for built-in TypeScript type stripping; CI pins 22.24.0`,
  };
}

interface UrlRule {
  /** Reject a path component (S3 signing covers only /<bucket>/<key>). */
  hostOnly: "fail" | "warn";
}

/**
 * Validate an http(s) endpoint URL. Returns a problem string, or null when
 * the URL is acceptable. Mirrors lib/config.ts validateEndpoint for the S3
 * endpoint (which is not exported from there) so the doctor agrees with the
 * backup config loader.
 */
function endpointProblem(raw: string, rule: UrlRule): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return `is not a valid URL`;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return `must use http(s), got "${url.protocol}//..."`;
  }
  if (url.pathname !== "/" && url.pathname !== "") {
    const problem =
      `must be host-only (no path component, got "${url.pathname}")`;
    if (rule.hostOnly === "fail") {
      return (
        problem +
        ": SigV4 signing covers only /<bucket>/<key>, so a path endpoint would" +
        " produce request URLs that diverge from the signed path"
      );
    }
    return problem;
  }
  if (url.search || url.hash) {
    return "must not contain a query string or fragment";
  }
  if (url.username || url.password) {
    return "must not contain embedded credentials";
  }
  return null;
}

/**
 * Offline checks: no network, no secret values in messages. Format checks
 * are skipped (not failed) when the variable is absent, because
 * "required-env" already names every missing variable.
 */
export function runOfflineChecks(
  env: Record<string, string | undefined>,
  nodeVersion: string,
): CheckResult[] {
  const checks: CheckResult[] = [];
  checks.push(checkNodeVersion(nodeVersion));

  const missing = REQUIRED_ENV_VARS.filter((name) => !env[name] || env[name]!.trim() === "");
  if (missing.length === 0) {
    checks.push({
      id: "required-env",
      status: "pass",
      message: `all ${REQUIRED_ENV_VARS.length} required variables are set`,
    });
  } else {
    checks.push({
      id: "required-env",
      status: "fail",
      message: `missing required variable(s): ${missing.join(", ")}`,
    });
  }

  const supabaseUrl = env.SUPABASE_URL;
  if (supabaseUrl && supabaseUrl.trim() !== "") {
    const problem = endpointProblem(supabaseUrl, { hostOnly: "warn" });
    if (problem === null) {
      checks.push({
        id: "supabase-url",
        status: "pass",
        message: "SUPABASE_URL is a valid host-only http(s) URL",
      });
    } else if (problem.startsWith("must be host-only")) {
      checks.push({
        id: "supabase-url",
        status: "warn",
        message: `SUPABASE_URL ${problem}; hosted and local-dev URLs are normally host-only`,
      });
    } else {
      checks.push({
        id: "supabase-url",
        status: "fail",
        message: `SUPABASE_URL ${problem}`,
      });
    }
  }

  const s3Endpoint = env.BACKUP_S3_ENDPOINT;
  if (s3Endpoint && s3Endpoint.trim() !== "") {
    const problem = endpointProblem(s3Endpoint, { hostOnly: "fail" });
    checks.push(
      problem === null
        ? {
            id: "s3-endpoint",
            status: "pass",
            message: "BACKUP_S3_ENDPOINT is a valid host-only http(s) endpoint",
          }
        : {
            id: "s3-endpoint",
            status: "fail",
            message: `BACKUP_S3_ENDPOINT ${problem}`,
          },
    );
  }

  if (env.BACKUP_ENCRYPTION_PASSPHRASE) {
    checks.push({
      id: "encryption",
      status: "pass",
      message: "BACKUP_ENCRYPTION_PASSPHRASE is set; backups will be encrypted",
    });
  } else {
    checks.push({
      id: "encryption",
      status: "fail",
      message:
        "BACKUP_ENCRYPTION_PASSPHRASE is not set; backups refuse to run " +
        "unencrypted without --allow-unencrypted and the workflow requires it",
    });
  }

  const prefix = normalizePrefix(env.BACKUP_S3_PREFIX ?? DEFAULT_PREFIX);
  checks.push({
    id: "s3-prefix",
    status: "pass",
    message: `effective destination prefix: "${prefix}"`,
  });
  if (env.BACKUP_S3_SESSION_TOKEN) {
    checks.push({
      id: "s3-session-token",
      status: "warn",
      message:
        "BACKUP_S3_SESSION_TOKEN is set (temporary credentials); confirm it " +
        "will still be valid when the schedule runs",
    });
  }

  return checks;
}

/**
 * Live READ-ONLY checks. The only calls made are Supabase listBuckets
 * (GET /storage/v1/bucket) and a single bounded S3 ListObjectsV2 page with
 * a delimiter under the backup prefix (GET /<bucket>?list-type=2&prefix=...
 * &delimiter=/&max-keys=1000; maxPages=1, so continuation tokens are never
 * followed and the request count is exactly one). No upload, download,
 * delete, bucket creation or restore is possible through the
 * SupabaseReadClient/S3ReadClient surfaces used here.
 */
export async function runLiveChecks(
  env: Record<string, string | undefined>,
  deps: LiveDeps,
): Promise<CheckResult[]> {
  const checks: CheckResult[] = [];

  try {
    const buckets = await deps.supabase.listBuckets();
    const ids = buckets.map((b) => b.id).sort();
    checks.push({
      id: "live-supabase-buckets",
      status: "pass",
      message:
        `Supabase Storage reachable: ${buckets.length} bucket(s)` +
        (ids.length > 0 ? `: ${ids.join(", ")}` : ""),
    });
  } catch (error) {
    checks.push({
      id: "live-supabase-buckets",
      status: "fail",
      message: `Supabase listBuckets failed: ${redactSecrets((error as Error).message, env)}`,
    });
  }

  const prefix = normalizePrefix(env.BACKUP_S3_PREFIX ?? DEFAULT_PREFIX);
  const bucket = env.BACKUP_S3_BUCKET ?? "";
  try {
    // Bounded to a single page: the preflight costs at most one list
    // request no matter how large the backup history is.
    const listing = await deps.s3.listObjects(`${prefix}/`, {
      delimiter: "/",
      maxKeys: DOCTOR_LIST_MAX_KEYS,
      maxPages: DOCTOR_LIST_MAX_PAGES,
    });
    const backupIds = listing.commonPrefixes
      .map((p) => p.replace(/\/+$/, ""))
      .map((p) => p.slice(p.lastIndexOf("/") + 1))
      .filter((id) => isValidBackupId(id))
      .sort(compareBackupIds);
    const newest = backupIds.length > 0 ? backupIds[backupIds.length - 1] : undefined;
    // S3 returns keys in lexicographic order, so a partial first page shows
    // the OLDEST backups; never claim a "newest" from a truncated listing.
    const message = listing.truncated
      ? `S3 destination reachable: bucket "${bucket}" listed under prefix "${prefix}" ` +
          `(bounded to the first page, up to ${DOCTOR_LIST_MAX_KEYS} entries; more may exist); ` +
          `at least ${backupIds.length} backup(s) visible` +
          `, ${listing.objects.length} object(s) directly under the prefix in this page`
      : `S3 destination reachable: bucket "${bucket}" listed under prefix "${prefix}"; ` +
          `${backupIds.length} existing backup(s)` +
          (newest ? `, newest: ${newest}` : ", none yet (first backup has not run)") +
          `, ${listing.objects.length} object(s) directly under the prefix`;
    checks.push({ id: "live-s3-destination", status: "pass", message });
  } catch (error) {
    checks.push({
      id: "live-s3-destination",
      status: "fail",
      message: `S3 destination list failed for bucket "${bucket}": ${redactSecrets((error as Error).message, env)}`,
    });
  }

  return checks;
}

export interface DoctorOptions {
  env: Record<string, string | undefined>;
  /** Defaults to process.version. */
  nodeVersion?: string;
  /** Request the read-only live checks. */
  live?: boolean;
}

/**
 * Run the doctor. Offline checks always run; live checks run only when
 * requested AND every offline check passed (a broken configuration cannot
 * produce meaningful live results, and the S3 client constructor would
 * throw on an invalid endpoint). When live is requested and no deps are
 * given, real clients are constructed from the environment.
 */
export async function runDoctor(
  options: DoctorOptions,
  deps?: LiveDeps,
): Promise<DoctorReport> {
  const env = options.env;
  const checks = runOfflineChecks(env, options.nodeVersion ?? process.version);
  let liveSkipped: string | undefined;

  if (options.live) {
    const failures = checks.filter((c) => c.status === "fail");
    if (failures.length > 0) {
      liveSkipped =
        `offline check(s) failed (${failures.map((c) => c.id).join(", ")}); ` +
        `live checks skipped`;
    } else {
      const liveDeps: LiveDeps = deps ?? {
        supabase: new SupabaseStorageClient({
          url: env.SUPABASE_URL ?? "",
          serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY ?? "",
        }),
        s3: new S3Client({
          endpoint: env.BACKUP_S3_ENDPOINT ?? "",
          region: env.BACKUP_S3_REGION ?? "",
          bucket: env.BACKUP_S3_BUCKET ?? "",
          accessKeyId: env.BACKUP_S3_ACCESS_KEY_ID ?? "",
          secretAccessKey: env.BACKUP_S3_SECRET_ACCESS_KEY ?? "",
          sessionToken: env.BACKUP_S3_SESSION_TOKEN || undefined,
          prefix: normalizePrefix(env.BACKUP_S3_PREFIX ?? DEFAULT_PREFIX),
        }),
      };
      checks.push(...(await runLiveChecks(env, liveDeps)));
    }
  }

  return {
    checks,
    ok: checks.every((c) => c.status !== "fail"),
    liveSkipped,
  };
}

/** Render the report; every line is swept through redactSecrets again. */
export function formatReport(
  report: DoctorReport,
  env: Record<string, string | undefined>,
  live: boolean,
): string {
  const lines: string[] = [];
  lines.push(
    live
      ? "Storage backup doctor: offline checks + READ-ONLY live checks " +
          "(listBuckets, one bounded S3 ListObjectsV2 page; no uploads, deletes, bucket creation or restores)"
      : "Storage backup doctor: offline checks only (pass --live for read-only live checks)",
  );
  let passed = 0;
  let warned = 0;
  let failed = 0;
  for (const check of report.checks) {
    if (check.status === "pass") passed++;
    else if (check.status === "warn") warned++;
    else failed++;
    const tag = check.status === "pass" ? "PASS" : check.status === "warn" ? "WARN" : "FAIL";
    lines.push(`  ${tag} ${check.id}: ${check.message}`);
  }
  if (report.liveSkipped) lines.push(`  SKIP live: ${report.liveSkipped}`);
  lines.push(`Summary: ${passed} passed, ${warned} warning(s), ${failed} failed`);
  return redactSecrets(lines.join("\n"), env);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const args = parseArgs(argv, new Set(["live", "help"]));
  if (args.flags.has("help")) {
    console.log(USAGE);
    return;
  }
  const unknown = [...args.values.keys()].filter((k) => k !== "live" && k !== "help");
  const unknownFlags = [...args.flags].filter((f) => f !== "live" && f !== "help");
  if (unknown.length > 0 || unknownFlags.length > 0) {
    console.error(`unknown argument(s): ${[...unknown, ...unknownFlags].join(", ")}`);
    console.error("pass --help for usage");
    process.exitCode = 2;
    return;
  }
  const live = args.flags.has("live");
  let report: DoctorReport;
  try {
    report = await runDoctor({ env: process.env, nodeVersion: process.version, live });
  } catch (error) {
    console.error(
      `doctor failed: ${redactSecrets((error as Error).message, process.env)}`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(formatReport(report, process.env, live));
  if (!report.ok) process.exitCode = 1;
}

// Run main() only when this file is executed directly, so importing it from
// tests has no side effects.
const invokedAsScript =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedAsScript) {
  await main();
}
