import { describe, expect, it } from "vitest";

import { passwordStrength, strengthScore } from "./password-strength";

/**
 * The counts are the Mantis template's and are asserted here so a later
 * "tidy-up" cannot quietly change what the meter means.
 */
describe("password strength", () => {
  it("counts the template's five signals", () => {
    expect(strengthScore("")).toBe(0);
    expect(strengthScore("abc")).toBe(0);
    expect(strengthScore("abcdef")).toBe(1); // length > 5
    expect(strengthScore("abcdefg")).toBe(1); // 7 is not > 7
    expect(strengthScore("abcdefgh")).toBe(2); // length > 5, length > 7
    expect(strengthScore("abcdefgh1")).toBe(3); // + a digit
    expect(strengthScore("abcdefgh1!")).toBe(4); // + a symbol
    expect(strengthScore("Abcdefgh1!")).toBe(5); // + mixed case
  });

  it("labels the score the way the template labels it", () => {
    expect(passwordStrength("abc")).toMatchObject({ label: "Poor", tone: "poor" });
    expect(passwordStrength("abcdefgh")).toMatchObject({ label: "Weak", tone: "weak" });
    expect(passwordStrength("abcdefgh1")).toMatchObject({ label: "Normal", tone: "weak" });
    expect(passwordStrength("abcdefgh1!")).toMatchObject({ label: "Good", tone: "good" });
    expect(passwordStrength("Abcdefgh1!")).toMatchObject({ label: "Strong", tone: "strong" });
  });

  it("never reports a tone the app has no colour for", () => {
    const tones = new Set<string>();
    for (const sample of ["", "a", "abcdef", "abcdefgh", "abcdefgh1", "abcdefgh1!", "Abcdefgh1!"]) {
      tones.add(passwordStrength(sample).tone);
    }

    for (const tone of tones) {
      expect(["poor", "weak", "normal", "good", "strong"]).toContain(tone);
    }
  });
});
