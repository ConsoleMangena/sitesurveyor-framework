import { beforeEach, describe, expect, it, vi } from "vitest";

const { rpc, from, invoke } = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock("../supabase/client.ts", () => ({
  supabase: {
    rpc,
    from,
    functions: { invoke },
  },
}));

import {
  adminAdjustCredits,
  adminBroadcastNotification,
  adminCancelSurveyRun,
  adminSetPlatformSetting,
  adminUserAction,
} from "./adminControls.ts";

beforeEach(() => {
  rpc.mockReset();
  from.mockReset();
  invoke.mockReset();
});

describe("adminControls", () => {
  it("adminAdjustCredits forwards the delta and reason and unwraps the row", async () => {
    rpc.mockResolvedValue({
      data: [{ transaction_id: "tx-1", remaining_balance: 4200 }],
      error: null,
    });
    const result = await adminAdjustCredits("ws-1", 1000, "goodwill credit");
    expect(rpc).toHaveBeenCalledWith("admin_adjust_workspace_credits", {
      p_workspace_id: "ws-1",
      p_delta: 1000,
      p_reason: "goodwill credit",
    });
    expect(result).toEqual({ transaction_id: "tx-1", remaining_balance: 4200 });
  });

  it("adminAdjustCredits surfaces RPC errors", async () => {
    rpc.mockResolvedValue({ data: null, error: new Error("below zero") });
    await expect(adminAdjustCredits("ws-1", -99999, "revoke")).rejects.toThrow("below zero");
  });

  it("adminCancelSurveyRun cancels without reversing anything", async () => {
    rpc.mockResolvedValue({
      data: [{ run_id: "r-1", new_status: "cancelled" }],
      error: null,
    });

    await expect(adminCancelSurveyRun("r-1", "stuck worker")).resolves.toBeUndefined();

    expect(rpc).toHaveBeenCalledWith("admin_cancel_survey_run", {
      p_run_id: "r-1",
      p_reason: "stuck worker",
    });
  });

  it("adminBroadcastNotification counts delivered rows", async () => {
    rpc.mockResolvedValue({
      data: [
        { notification_id: "n1", user_id: "u1" },
        { notification_id: "n2", user_id: "u2" },
      ],
      error: null,
    });
    await expect(adminBroadcastNotification("Hi", "body", "/link")).resolves.toBe(2);
  });

  it("adminSetPlatformSetting upserts via RPC", async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    await adminSetPlatformSetting("banner", { enabled: true, text: "Hello" }, "desc");
    expect(rpc).toHaveBeenCalledWith("admin_set_platform_setting", {
      p_key: "banner",
      p_value: { enabled: true, text: "Hello" },
      p_description: "desc",
    });
  });

  it("adminUserAction posts to the edge function and unwraps the recovery link", async () => {
    invoke.mockResolvedValue({
      data: { ok: true, recovery_link: "https://example.test/reset#token" },
      error: null,
    });
    const result = await adminUserAction("reset_password", "u-9");
    expect(invoke).toHaveBeenCalledWith("admin-user-actions", {
      body: { action: "reset_password", userId: "u-9", reason: null },
    });
    expect(result.recovery_link).toContain("reset");
  });

  it("adminUserAction surfaces the edge function error message", async () => {
    invoke.mockResolvedValue({
      data: { error: "platform administrators cannot be suspended" },
      error: new Error("Edge Function returned a non-2xx status code"),
    });
    await expect(adminUserAction("suspend", "u-1", "reason")).rejects.toThrow(
      "platform administrators cannot be suspended",
    );
  });
});
