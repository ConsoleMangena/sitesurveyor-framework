import { test } from "node:test";
import assert from "node:assert/strict";
import {
  backupIdFromKey,
  compareBackupIds,
  formatBackupId,
  isValidBackupId,
  parseBackupId,
} from "../lib/layout.ts";

test("formatBackupId produces millisecond-precision ids", () => {
  assert.equal(formatBackupId(new Date("2025-12-28T01:59:00.123Z")), "20251228T015900.123Z");
  assert.equal(formatBackupId(new Date("2025-12-28T01:59:00.000Z")), "20251228T015900.000Z");
});

test("isValidBackupId accepts new and legacy ids, rejects everything else", () => {
  assert.equal(isValidBackupId("20251228T015900.123Z"), true);
  assert.equal(isValidBackupId("20251228T015900Z"), true); // legacy
  assert.equal(isValidBackupId("random-folder"), false);
  assert.equal(isValidBackupId("notes.txt"), false);
  assert.equal(isValidBackupId("20251228T015900"), false); // no Z
  assert.equal(isValidBackupId("20251228T015900.12Z"), false); // 2-digit ms
  assert.equal(isValidBackupId("20251228T015900.1234Z"), false); // 4-digit ms
  assert.equal(isValidBackupId("2025-12-28T01:59:00Z"), false); // dashes
});

test("parseBackupId rejects rolled-over calendar dates", () => {
  assert.equal(parseBackupId("20251340T000000Z"), null); // month 13
  assert.equal(parseBackupId("20250230T000000Z"), null); // February 30
  assert.equal(parseBackupId("20251228T246000Z"), null); // hour 24
  assert.equal(parseBackupId("00990101T000000Z"), null); // 2-digit year rollover
  assert.ok(parseBackupId("20250228T000000Z") !== null); // real date
  assert.ok(parseBackupId("20250228T000000.999Z") !== null);
});

test("compareBackupIds orders mixed legacy and millisecond ids chronologically", () => {
  // A legacy id counts as .000 within its second.
  assert.ok(compareBackupIds("20251228T015900Z", "20251228T015900.500Z") < 0);
  assert.ok(compareBackupIds("20251228T015900.500Z", "20251228T015900Z") > 0);
  assert.ok(compareBackupIds("20251228T015900Z", "20251228T015901.000Z") < 0);
  assert.ok(compareBackupIds("20251227T235959.999Z", "20251228T000000Z") < 0);
  // Exact instant tie (legacy vs .000) falls back to lexicographic order.
  assert.ok(compareBackupIds("20251228T015900Z", "20251228T015900.000Z") > 0);
  // Unparseable ids fall back to lexicographic order.
  assert.ok(compareBackupIds("abc", "abd") < 0);
});

test("backupIdFromKey extracts the first path segment under the prefix", () => {
  assert.equal(
    backupIdFromKey("backups", "backups/20251228T015900.000Z/manifest.json"),
    "20251228T015900.000Z",
  );
  assert.equal(backupIdFromKey("backups", "other/20251228T015900Z/manifest.json"), null);
  assert.equal(backupIdFromKey("backups", "backups/"), null);
});
