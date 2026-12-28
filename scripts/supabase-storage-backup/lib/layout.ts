// Destination key layout shared by backup, restore and retention.
//
// Every backup lives under one prefix in the S3-compatible bucket:
//
//   <prefix>/<backupId>/manifest.json[.enc]
//   <prefix>/<backupId>/objects/<bucket>/<object key>[.enc]
//
// backupId is a UTC timestamp. NEW ids carry millisecond precision
// (YYYYMMDDTHHMMSS.mmmZ) so two local runs started within the same second
// cannot collide on the destination prefix; LEGACY second-precision ids
// (YYYYMMDDTHHMMSSZ) remain valid everywhere (restore, latest-resolution,
// retention). Ordering never relies on raw lexicographic sort: ids are parsed
// to instants and compared numerically, with legacy ids counting as .000
// within their second (see compareBackupIds).

/** Strip leading/trailing slashes so prefixes compose cleanly. */
export function normalizePrefix(prefix: string): string {
  return prefix.replace(/^\/+|\/+$/g, "");
}

/**
 * UTC timestamp backup id with millisecond precision, e.g. 20251228T015900.123Z.
 * (Stripping dashes/colons from the ISO string keeps the .mmm fraction.)
 */
export function formatBackupId(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "");
}

const BACKUP_ID_PATTERN =
  /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(?:\.(\d{3}))?Z$/;

/**
 * Parse a backup id (new millisecond or legacy second precision) to
 * milliseconds since the epoch. Returns null for anything that is not a
 * real calendar timestamp — including rolled-over dates like month 13 or
 * February 30, which a plain regex would accept.
 */
export function parseBackupId(id: string): number | null {
  const m = BACKUP_ID_PATTERN.exec(id);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  const ms = m[7] ? Number(m[7]) : 0;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  const time = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  const d = new Date(time);
  // Round-trip the components to reject rolled-over dates (Date.UTC
  // normalizes e.g. Feb 30 into March) and 2-digit years (Date.UTC maps
  // 0-99 to 1900+year).
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day ||
    d.getUTCHours() !== hour ||
    d.getUTCMinutes() !== minute ||
    d.getUTCSeconds() !== second ||
    d.getUTCMilliseconds() !== ms
  ) {
    return null;
  }
  return time;
}

/**
 * True only for ids this tool generates or accepts (YYYYMMDDTHHMMSS.mmmZ or
 * legacy YYYYMMDDTHHMMSSZ). Retention and latest-resolution use this so
 * unrelated folders under a shared prefix are never treated as backups.
 */
export function isValidBackupId(id: string): boolean {
  return parseBackupId(id) !== null;
}

/**
 * Chronological comparator for backup ids. Parsed ids compare numerically
 * (a legacy id counts as .000 within its second); unparseable ids and exact
 * ties fall back to lexicographic order so sorting is always total.
 */
export function compareBackupIds(a: string, b: string): number {
  const pa = parseBackupId(a);
  const pb = parseBackupId(b);
  if (pa !== null && pb !== null && pa !== pb) return pa - pb;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function backupRoot(prefix: string, backupId: string): string {
  return `${normalizePrefix(prefix)}/${backupId}`;
}

export function manifestKey(prefix: string, backupId: string, encrypted: boolean): string {
  return `${backupRoot(prefix, backupId)}/manifest.json${encrypted ? ".enc" : ""}`;
}

export function objectKey(
  prefix: string,
  backupId: string,
  bucket: string,
  key: string,
  encrypted: boolean,
): string {
  return `${backupRoot(prefix, backupId)}/objects/${bucket}/${key}${encrypted ? ".enc" : ""}`;
}

/**
 * Extract the backup id from a destination key, or null when the key is not
 * under this prefix (or is the prefix root itself).
 */
export function backupIdFromKey(prefix: string, key: string): string | null {
  const root = normalizePrefix(prefix) + "/";
  if (!key.startsWith(root)) return null;
  const rest = key.slice(root.length);
  const slash = rest.indexOf("/");
  const id = slash === -1 ? rest : rest.slice(0, slash);
  return id.length > 0 ? id : null;
}

/** True when the key looks like a manifest (plain or encrypted). */
export function isManifestKey(key: string): boolean {
  return key.endsWith("/manifest.json") || key.endsWith("/manifest.json.enc");
}
