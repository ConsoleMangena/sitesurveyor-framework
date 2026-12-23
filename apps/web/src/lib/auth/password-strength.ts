/**
 * Password strength, ported from the Mantis template's `utils/password-strength`.
 *
 * The template counts five things and labels the total: length past 5, length
 * past 7, a digit, a symbol, and mixed case. The counts are kept exactly —
 * what changes is the output. The template returns MUI palette paths
 * (`'warning.dark'`) that only a MUI theme can resolve, so this returns a tone
 * name the caller maps onto a CSS token instead.
 *
 * This is guidance beside a field, never a gate: the only rule the form
 * enforces is the zod schema's floor. A password rated "Poor" here still
 * submits, because the meter is advice and the schema is the contract.
 */

export type StrengthTone = "poor" | "weak" | "normal" | "good" | "strong";

export interface PasswordStrength {
  /** 0–5, exactly as the template counts it. */
  score: number;
  label: string;
  tone: StrengthTone;
}

const HAS_NUMBER = /[0-9]/;
const HAS_LOWER = /[a-z]/;
const HAS_UPPER = /[A-Z]/;
const HAS_SPECIAL = /[!#@$%^&*)(+=._-]/;

/** The template's count, unchanged: five signals, one point each. */
export function strengthScore(password: string): number {
  let score = 0;
  if (password.length > 5) score += 1;
  if (password.length > 7) score += 1;
  if (HAS_NUMBER.test(password)) score += 1;
  if (HAS_SPECIAL.test(password)) score += 1;
  if (HAS_LOWER.test(password) && HAS_UPPER.test(password)) score += 1;
  return score;
}

/** The template's labels, mapped onto four tones the app can colour. */
export function passwordStrength(password: string): PasswordStrength {
  const score = strengthScore(password);

  if (score < 2) return { score, label: "Poor", tone: "poor" };
  if (score < 3) return { score, label: "Weak", tone: "weak" };
  if (score < 4) return { score, label: "Normal", tone: "weak" };
  if (score < 5) return { score, label: "Good", tone: "good" };
  return { score, label: "Strong", tone: "strong" };
}
