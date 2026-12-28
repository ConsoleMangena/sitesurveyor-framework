// Retention planning, kept pure so it is trivially testable.
//
// Backup ids are UTC timestamps; ordering goes through compareBackupIds so
// new millisecond-precision ids and legacy second-precision ids mix
// chronologically (a legacy id counts as .000 within its second).
// Deletion itself is orchestrated by the backup run and only ever happens
// when explicitly requested (--apply-retention).

import { compareBackupIds } from "./layout.ts";

export interface RetentionPlan {
  /** Backup ids that survive, newest first. */
  keep: string[];
  /** Backup ids that are old enough to delete, newest first. */
  remove: string[];
}

export function planRetention(backupIds: string[], keep: number): RetentionPlan {
  if (!Number.isInteger(keep) || keep < 0) {
    throw new Error(`retention keep count must be a non-negative integer, got ${keep}`);
  }
  const unique = [...new Set(backupIds)];
  const newestFirst = unique.sort(compareBackupIds).reverse();
  return {
    keep: newestFirst.slice(0, keep),
    remove: newestFirst.slice(keep),
  };
}
