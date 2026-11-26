import { assertEquals } from "jsr:@std/assert@1";

import { ACTIONS, validateUserAction } from "./index.ts";

const CALLER = "11111111-1111-1111-1111-111111111111";
const TARGET = "22222222-2222-2222-2222-222222222222";

Deno.test("accepts every supported action with a target user", () => {
  for (const action of ACTIONS) {
    const result = validateUserAction(
      { action, userId: TARGET, reason: action === "suspend" ? "abuse reports" : undefined },
      CALLER,
    );
    assertEquals(result.ok, true);
    if (result.ok) {
      assertEquals(result.action, action);
      assertEquals(result.userId, TARGET);
    }
  }
});

Deno.test("rejects unknown actions and missing fields", () => {
  assertEquals(validateUserAction({ action: "promote", userId: TARGET }, CALLER), {
    ok: false,
    status: 400,
    error: "unknown action: promote",
  });
  const missing = validateUserAction({ action: "delete" }, CALLER);
  assertEquals(missing.ok, false);
  if (!missing.ok) assertEquals(missing.status, 400);
  assertEquals(validateUserAction(null, CALLER).ok, false);
  assertEquals(validateUserAction("nope", CALLER).ok, false);
});

Deno.test("suspension requires a written reason", () => {
  const short = validateUserAction({ action: "suspend", userId: TARGET, reason: "ab" }, CALLER);
  assertEquals(short.ok, false);
  if (!short.ok) assertEquals(short.error, "a suspension needs a written reason");
  const ok = validateUserAction({ action: "suspend", userId: TARGET, reason: "  repeated abuse  " }, CALLER);
  assertEquals(ok.ok, true);
  if (ok.ok) assertEquals(ok.reason, "repeated abuse");
});

Deno.test("admins cannot suspend or delete themselves", () => {
  for (const action of ["suspend", "unsuspend", "delete"] as const) {
    const result = validateUserAction({ action, userId: CALLER, reason: "test reason" }, CALLER);
    assertEquals(result.ok, false);
    if (!result.ok) assertEquals(result.error, "you cannot perform this action on yourself");
  }
  // A self password reset is allowed.
  assertEquals(validateUserAction({ action: "reset_password", userId: CALLER }, CALLER).ok, true);
});
