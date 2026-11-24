import { describe, expect, it } from "vitest";
import {
  readPreference,
  WORKSPACE_PREFERENCE_DEFAULTS,
  type WorkspacePreferenceKey,
} from "./workspaceSettings.ts";

const keys = Object.keys(WORKSPACE_PREFERENCE_DEFAULTS) as WorkspacePreferenceKey[];

describe("readPreference", () => {
  it("falls back to defaults when no row or blob is present", () => {
    for (const key of keys) {
      expect(readPreference(null, key)).toBe(WORKSPACE_PREFERENCE_DEFAULTS[key]);
      expect(readPreference({ settings: {} }, key)).toBe(WORKSPACE_PREFERENCE_DEFAULTS[key]);
      expect(readPreference({ settings: null as never }, key)).toBe(
        WORKSPACE_PREFERENCE_DEFAULTS[key],
      );
    }
  });

  it("reads stored booleans and ignores non-boolean values", () => {
    expect(readPreference({ settings: { allow_team_invites: false } }, "allow_team_invites")).toBe(
      false,
    );
    expect(
      readPreference({ settings: { require_admin_approval: true } }, "require_admin_approval"),
    ).toBe(true);
    expect(readPreference({ settings: { notify_email: "no" } }, "notify_email")).toBe(true);
  });
});
