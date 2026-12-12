/**
 * SMS as the second factor: the phone a user enrols, and the code that proves
 * it at sign-in.
 *
 * Supabase Auth owns the factor lifecycle (enrol, challenge, verify, unenrol)
 * and Twilio only carries the message, so this module is a thin, typed wrapper
 * plus the two decisions that are ours:
 *
 *  1. what counts as a phone number worth sending a code to, and
 *  2. when a session is still short of a second factor.
 *
 * Nothing here is a security boundary on its own. The boundary is the `aal`
 * claim in the JWT, which the database can require; this module exists so the
 * app asks for the code instead of letting a half-authenticated session wander.
 */

import { supabase } from "../supabase/client.ts";

/**
 * Normalises a typed phone number to E.164, or null when it cannot be one.
 *
 * Punctuation is stripped and a leading `00` becomes `+`; nothing else is
 * guessed. A trunk digit is not repaired ("+44 (0)20…" keeps the zero), because
 * the result is the number a code is sent to and a wrong guess sends somebody
 * else's code to somebody else's phone.
 */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let value = raw.trim();
  if (!value) return null;
  if (value.startsWith("00")) value = `+${value.slice(2)}`;
  value = value.replace(/[\s()\-.]/g, "");
  if (!/^\+[1-9][0-9]{7,14}$/.test(value)) return null;
  return value;
}

/** One enrolled phone factor, as the settings screen shows it. */
export interface PhoneFactor {
  id: string;
  phone: string | null;
  /** A factor awaiting its first code is not a second factor yet. */
  verified: boolean;
}

interface RawFactor {
  id: string;
  phone?: string | null;
  status?: string;
  factor_type?: string;
}

function toPhoneFactor(factor: RawFactor): PhoneFactor {
  return {
    id: factor.id,
    phone: factor.phone ?? null,
    verified: factor.status === "verified",
  };
}

export async function listPhoneFactors(): Promise<PhoneFactor[]> {
  const { data, error } = await supabase.auth.mfa.listFactors();
  if (error) throw error;
  const all = (data?.all ?? []) as RawFactor[];
  return all.filter((factor) => factor.factor_type === "phone").map(toPhoneFactor);
}

/** The verified factor, if the account has one. */
export async function verifiedPhoneFactor(): Promise<PhoneFactor | null> {
  const factors = await listPhoneFactors();
  return factors.find((factor) => factor.verified) ?? null;
}

/**
 * Enrols a number and asks Auth to text the first code.
 *
 * The two calls are one act: an enrolled-but-unchallenged factor is invisible,
 * so callers get both ids and cannot forget the challenge.
 */
export async function enrolPhoneFactor(
  phone: string,
): Promise<{ factorId: string; challengeId: string }> {
  const normalised = normalizePhone(phone);
  if (!normalised) throw new Error("Enter the number with its country code, e.g. +263771234567.");

  const { data, error } = await supabase.auth.mfa.enroll({
    factorType: "phone",
    phone: normalised,
  });
  if (error) throw error;
  const factorId = data?.id;
  if (!factorId) throw new Error("The phone factor could not be created.");

  const challenge = await supabase.auth.mfa.challenge({ factorId });
  if (challenge.error) throw challenge.error;
  const challengeId = challenge.data?.id;
  if (!challengeId) throw new Error("A verification code could not be sent.");
  return { factorId, challengeId };
}

/**
 * Completes enrolment, or satisfies the challenge at sign-in.
 *
 * The challenge id is required: the code only means something against the
 * challenge it was minted for, so a stale form cannot verify a fresh one.
 */
export async function verifyPhoneFactor(options: {
  factorId: string;
  challengeId: string;
  code: string;
}): Promise<void> {
  const code = options.code.trim();
  if (!/^[0-9]{6}$/.test(code)) throw new Error("Enter the six-digit code from the message.");

  const { error } = await supabase.auth.mfa.verify({
    factorId: options.factorId,
    challengeId: options.challengeId,
    code,
  });
  if (error) throw error;
}

/**
 * Texts a fresh code for a factor that already exists.
 *
 * Sign-in challenges are minted per attempt, so the gate asks for one every time
 * it opens rather than reusing whatever the last page left behind.
 */
export async function challengePhoneFactor(factorId: string): Promise<string> {
  const { data, error } = await supabase.auth.mfa.challenge({ factorId });
  if (error) throw error;
  const challengeId = data?.id;
  if (!challengeId) throw new Error("A verification code could not be sent.");
  return challengeId;
}

/** Removes the factor. The account drops back to one credential. */
export async function removePhoneFactor(factorId: string): Promise<void> {
  const { error } = await supabase.auth.mfa.unenroll({ factorId });
  if (error) throw error;
}

export interface AssuranceState {
  currentLevel: string | null;
  nextLevel: string | null;
  /** Signed in, but the account has a factor this session has not satisfied. */
  needsStepUp: boolean;
}

/**
 * How far this session has got through the account's factors.
 *
 * `needsStepUp` is the one the app acts on: it means the password (or wallet)
 * was accepted and a code is still owed. Nothing else about the session changes
 * until that code arrives.
 */
export async function assuranceState(): Promise<AssuranceState> {
  const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (error) throw error;
  const currentLevel = data?.currentLevel ?? null;
  const nextLevel = data?.nextLevel ?? null;
  return {
    currentLevel,
    nextLevel,
    needsStepUp: currentLevel === "aal1" && nextLevel === "aal2",
  };
}
