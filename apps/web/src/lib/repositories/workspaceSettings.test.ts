import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearWorkspaceSecret,
  getWorkspaceSecret,
  readPreference,
  setWorkspaceSecret,
  WORKSPACE_PREFERENCE_DEFAULTS,
  type WorkspacePreferenceKey,
} from "./workspaceSettings.ts";
import { supabase } from "../supabase/client.ts";

vi.mock("../supabase/client.ts", () => ({
  supabase: { from: vi.fn(), auth: { getUser: vi.fn() } },
}));

const fromMock = vi.mocked(supabase.from);
const getUserMock = vi.mocked(supabase.auth.getUser);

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

describe("workspace secrets", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it("rejects an empty value without touching the database", async () => {
    await expect(setWorkspaceSecret("ws-1", "sliderule_api_key", "   ")).rejects.toThrow(
      /Enter the SlideRule API key/,
    );
    expect(fromMock).not.toHaveBeenCalled();
  });

  it("rejects a value the engine would refuse, without touching the database", async () => {
    // The engine caps a secret at 4096 characters, so the field must not
    // accept one that the next run would reject.
    await expect(
      setWorkspaceSecret("ws-1", "earthdata_token", "x".repeat(4097)),
    ).rejects.toThrow(/longer than 4096 characters/);
    expect(fromMock).not.toHaveBeenCalled();
  });

  it("trims, stamps and mirrors a saved key", async () => {
    getUserMock.mockResolvedValue({ data: { user: { id: "user-1" } }, error: null } as never);
    const upsert = vi.fn(async () => ({ error: null }));
    fromMock.mockReturnValue({ upsert } as never);

    const saved = await setWorkspaceSecret("ws-1", "sliderule_api_key", "  sr-key-123  ");

    expect(saved).toBe("sr-key-123");
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        workspace_id: "ws-1",
        sliderule_api_key: "sr-key-123",
        source: "settings_page",
        updated_by: "user-1",
        updated_at: expect.any(String),
      }),
      { onConflict: "workspace_id" },
    );
    expect(localStorage.getItem("wb:sliderule-key")).toBe("sr-key-123");
    expect(localStorage.getItem("wb:earthdata-token")).toBeNull();
  });

  it("returns null when the workspace has no secret", async () => {
    fromMock.mockReturnValue({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
    } as never);

    await expect(getWorkspaceSecret("ws-1", "sliderule_api_key")).resolves.toBeNull();
  });

  it("clears both the row and the local mirror", async () => {
    localStorage.setItem("wb:sliderule-key", "old-key");
    const eq = vi.fn(async () => ({ error: null }));
    fromMock.mockReturnValue({
      // The row holds every secret, so clearing reads it first; with nothing
      // else stored the row itself goes.
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: { sliderule_api_key: "old-key", earthdata_token: null },
            error: null,
          }),
        }),
      }),
      delete: () => ({ eq }),
    } as never);

    await clearWorkspaceSecret("ws-1", "sliderule_api_key");

    expect(eq).toHaveBeenCalledWith("workspace_id", "ws-1");
    expect(localStorage.getItem("wb:sliderule-key")).toBeNull();
  });

  it("keeps the row when another secret is still stored", async () => {
    localStorage.setItem("wb:sliderule-key", "old-key");
    const eq = vi.fn(async () => ({ error: null }));
    const update = vi.fn(() => ({ eq }));
    fromMock.mockReturnValue({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: { sliderule_api_key: "old-key", earthdata_token: "ed-token" },
            error: null,
          }),
        }),
      }),
      update,
    } as never);

    await clearWorkspaceSecret("ws-1", "sliderule_api_key");

    expect(update).toHaveBeenCalledWith({ sliderule_api_key: null });
    expect(localStorage.getItem("wb:sliderule-key")).toBeNull();
  });
});
