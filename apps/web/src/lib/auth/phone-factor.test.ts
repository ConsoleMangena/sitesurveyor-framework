import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  assuranceState,
  enrolPhoneFactor,
  listPhoneFactors,
  normalizePhone,
  removePhoneFactor,
  verifyPhoneFactor,
  verifiedPhoneFactor,
} from "./phone-factor.ts";

// Hoisted: vi.mock's factory runs before the module body, so the stub has to
// exist first or the client import reads an uninitialised binding.
const mfa = vi.hoisted(() => ({
  listFactors: vi.fn(),
  enroll: vi.fn(),
  challenge: vi.fn(),
  verify: vi.fn(),
  unenroll: vi.fn(),
  getAuthenticatorAssuranceLevel: vi.fn(),
}));

vi.mock("../supabase/client.ts", () => ({
  supabase: { auth: { mfa } },
}));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("normalizePhone", () => {
  it("keeps E.164 and strips what people type around it", () => {
    expect(normalizePhone("+263771234567")).toBe("+263771234567");
    expect(normalizePhone(" +263 77 123 4567 ")).toBe("+263771234567");
    expect(normalizePhone("00263771234567")).toBe("+263771234567");
    expect(normalizePhone("+1 (415) 867-5309")).toBe("+14158675309");
  });

  it("refuses anything it cannot send a code to", () => {
    expect(normalizePhone("")).toBeNull();
    expect(normalizePhone(null)).toBeNull();
    // No country code: a national number cannot be routed.
    expect(normalizePhone("0771234567")).toBeNull();
    expect(normalizePhone("+0123456789")).toBeNull();
    expect(normalizePhone("+26377abc4567")).toBeNull();
    expect(normalizePhone("+1234567")).toBeNull();
    expect(normalizePhone("+1234567890123456")).toBeNull();
  });
});

describe("listPhoneFactors", () => {
  it("reports the phone factors and whether each is proven", async () => {
    mfa.listFactors.mockResolvedValue({
      data: {
        all: [
          { id: "f1", factor_type: "phone", status: "verified", phone: "+263771234567" },
          { id: "f2", factor_type: "phone", status: "unverified", phone: "+263779999999" },
          { id: "f3", factor_type: "totp", status: "verified" },
        ],
      },
      error: null,
    });

    expect(await listPhoneFactors()).toEqual([
      { id: "f1", phone: "+263771234567", verified: true },
      { id: "f2", phone: "+263779999999", verified: false },
    ]);
  });

  it("finds the proven number, ignoring a half-finished enrolment", async () => {
    mfa.listFactors.mockResolvedValue({
      data: {
        all: [
          { id: "f2", factor_type: "phone", status: "unverified" },
          { id: "f1", factor_type: "phone", status: "verified", phone: "+263771234567" },
        ],
      },
      error: null,
    });

    expect(await verifiedPhoneFactor()).toEqual({
      id: "f1",
      phone: "+263771234567",
      verified: true,
    });
  });

  it("has nothing to ask for when the account has no phone factor", async () => {
    mfa.listFactors.mockResolvedValue({ data: { all: [] }, error: null });
    expect(await verifiedPhoneFactor()).toBeNull();
  });
});

describe("enrolPhoneFactor", () => {
  it("normalises the number, enrols it, and asks Auth for the first code", async () => {
    mfa.enroll.mockResolvedValue({ data: { id: "factor-1" }, error: null });
    mfa.challenge.mockResolvedValue({ data: { id: "challenge-1" }, error: null });

    await expect(enrolPhoneFactor(" +263 77 123 4567 ")).resolves.toEqual({
      factorId: "factor-1",
      challengeId: "challenge-1",
    });
    expect(mfa.enroll).toHaveBeenCalledWith({
      factorType: "phone",
      phone: "+263771234567",
    });
    expect(mfa.challenge).toHaveBeenCalledWith({ factorId: "factor-1" });
  });

  it("refuses a number it cannot route instead of enrolling garbage", async () => {
    await expect(enrolPhoneFactor("0771234567")).rejects.toThrow(/country code/i);
    expect(mfa.enroll).not.toHaveBeenCalled();
  });

  it("reports a factor that was created but never given a code", async () => {
    mfa.enroll.mockResolvedValue({ data: { id: "factor-1" }, error: null });
    mfa.challenge.mockResolvedValue({ data: null, error: null });

    await expect(enrolPhoneFactor("+263771234567")).rejects.toThrow(/could not be sent/i);
  });
});

describe("verifyPhoneFactor", () => {
  it("checks the code against the challenge it belongs to", async () => {
    mfa.verify.mockResolvedValue({ data: {}, error: null });

    await verifyPhoneFactor({ factorId: "f1", challengeId: "c1", code: " 123456 " });
    expect(mfa.verify).toHaveBeenCalledWith({
      factorId: "f1",
      challengeId: "c1",
      code: "123456",
    });
  });

  it("will not spend a request on something that is not a six-digit code", async () => {
    await expect(
      verifyPhoneFactor({ factorId: "f1", challengeId: "c1", code: "12 34" }),
    ).rejects.toThrow(/six-digit/i);
    expect(mfa.verify).not.toHaveBeenCalled();
  });

  it("passes Auth's refusal through, so the screen can say what was wrong", async () => {
    mfa.verify.mockResolvedValue({ data: null, error: new Error("Invalid TOTP code entered") });
    await expect(
      verifyPhoneFactor({ factorId: "f1", challengeId: "c1", code: "000000" }),
    ).rejects.toThrow("Invalid TOTP code entered");
  });
});

describe("removePhoneFactor", () => {
  it("unenrols the factor by id", async () => {
    mfa.unenroll.mockResolvedValue({ data: {}, error: null });
    await removePhoneFactor("f1");
    expect(mfa.unenroll).toHaveBeenCalledWith({ factorId: "f1" });
  });
});

describe("assuranceState", () => {
  it("asks for a code only when the session is short of the account's factors", async () => {
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal2" },
      error: null,
    });
    expect(await assuranceState()).toEqual({
      currentLevel: "aal1",
      nextLevel: "aal2",
      needsStepUp: true,
    });
  });

  it("stays quiet for an account with no factors", async () => {
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal1" },
      error: null,
    });
    expect((await assuranceState()).needsStepUp).toBe(false);
  });

  it("stays quiet once the code has been given", async () => {
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal2", nextLevel: "aal2" },
      error: null,
    });
    expect((await assuranceState()).needsStepUp).toBe(false);
  });
});
