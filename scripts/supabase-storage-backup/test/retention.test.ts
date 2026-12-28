import { test } from "node:test";
import assert from "node:assert/strict";
import { planRetention } from "../lib/retention.ts";

test("keeps the newest N backup ids (timestamp ids sort chronologically)", () => {
  const plan = planRetention(
    ["20250101T000000Z", "20250601T000000Z", "20250301T000000Z"],
    2,
  );
  assert.deepEqual(plan.keep, ["20250601T000000Z", "20250301T000000Z"]);
  assert.deepEqual(plan.remove, ["20250101T000000Z"]);
});

test("keep=0 removes everything", () => {
  const plan = planRetention(["20250101T000000Z", "20250601T000000Z"], 0);
  assert.deepEqual(plan.keep, []);
  assert.deepEqual(plan.remove, ["20250601T000000Z", "20250101T000000Z"]);
});

test("keep larger than the count removes nothing", () => {
  const plan = planRetention(["20250101T000000Z"], 5);
  assert.deepEqual(plan.keep, ["20250101T000000Z"]);
  assert.deepEqual(plan.remove, []);
});

test("duplicate ids are collapsed", () => {
  const plan = planRetention(["20250101T000000Z", "20250101T000000Z"], 1);
  assert.deepEqual(plan.keep, ["20250101T000000Z"]);
  assert.deepEqual(plan.remove, []);
});

test("invalid keep counts are rejected", () => {
  assert.throws(() => planRetention([], -1), { message: /non-negative integer/ });
  assert.throws(() => planRetention([], 1.5), { message: /non-negative integer/ });
});

test("mixed legacy and millisecond ids order chronologically", () => {
  // Legacy ids count as .000 within their second.
  const plan = planRetention(
    ["20251228T015900Z", "20251228T015900.500Z", "20251227T000000.000Z"],
    2,
  );
  assert.deepEqual(plan.keep, ["20251228T015900.500Z", "20251228T015900Z"]);
  assert.deepEqual(plan.remove, ["20251227T000000.000Z"]);
});
