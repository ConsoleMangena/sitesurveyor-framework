import { beforeEach, describe, expect, it, vi } from "vitest";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));

vi.mock("../supabase/client.ts", () => ({
  supabase: { rpc },
}));

import {
  adminCreatePromoCode,
  adminListPromoCodes,
  adminSetPromoCodeActive,
  redeemPromoCode,
} from "./promoCodes.ts";

beforeEach(() => {
  rpc.mockReset();
});

describe("promoCodes", () => {
  it("redeemPromoCode unwraps the credited row and strips SQL prefixes from errors", async () => {
    rpc.mockResolvedValueOnce({
      data: [{ code: "LAUNCH50", credits: 100, workspace_id: "ws-1" }],
      error: null,
    });
    await expect(redeemPromoCode(" launch50 ")).resolves.toEqual({ code: "LAUNCH50", credits: 100 });
    expect(rpc).toHaveBeenCalledWith("redeem_promo_code", { p_code: "launch50" });

    rpc.mockResolvedValueOnce({ data: null, error: { message: "22012: That promo code has expired" } });
    await expect(redeemPromoCode("OLD")).rejects.toThrow("That promo code has expired");
  });

  it("adminCreatePromoCode normalizes the payload and returns the id", async () => {
    rpc.mockResolvedValueOnce({ data: "pc-1", error: null });
    const id = await adminCreatePromoCode({
      code: "launch50",
      credits: 100,
      label: "Launch",
      maxRedemptions: 500,
      expiresAt: "2027-01-01T00:00:00.000Z",
    });
    expect(id).toBe("pc-1");
    expect(rpc).toHaveBeenCalledWith("admin_create_promo_code", {
      p_code: "launch50",
      p_credits: 100,
      p_label: "Launch",
      p_max_redemptions: 500,
      p_per_user_limit: 1,
      p_expires_at: "2027-01-01T00:00:00.000Z",
    });
  });

  it("adminListPromoCodes coerces numeric fields", async () => {
    rpc.mockResolvedValueOnce({
      data: [
        {
          id: "pc-1",
          code: "LAUNCH50",
          label: null,
          credits: "100",
          max_redemptions: null,
          per_user_limit: 1,
          active: true,
          starts_at: null,
          expires_at: null,
          created_at: "2026-12-16",
          redemption_count: "3",
        },
      ],
      error: null,
    });
    const rows = await adminListPromoCodes();
    expect(rows[0].credits).toBe(100);
    expect(rows[0].redemption_count).toBe(3);
  });

  it("adminSetPromoCodeActive forwards id and flag", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: null });
    await adminSetPromoCodeActive("pc-1", false);
    expect(rpc).toHaveBeenCalledWith("admin_set_promo_code_active", {
      p_promo_code_id: "pc-1",
      p_active: false,
    });
  });
});
