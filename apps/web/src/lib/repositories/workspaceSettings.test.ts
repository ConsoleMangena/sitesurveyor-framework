import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearWorkspaceDeafricaToken,
  DEAFRICA_TOKEN_MIRROR_KEY,
  getWorkspaceDeafricaToken,
  readPreference,
  setWorkspaceDeafricaToken,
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

describe("workspace DE Africa token", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it("rejects an empty token without touching the database", async () => {
    await expect(setWorkspaceDeafricaToken("ws-1", "   ")).rejects.toThrow(
      /Enter the DE Africa token/,
    );
    expect(fromMock).not.toHaveBeenCalled();
  });

  it("rejects a token the engine would refuse, without touching the database", async () => {
    // The engine caps tokens at 512 characters, so the field must not accept
    // one that the next run would reject.
    await expect(setWorkspaceDeafricaToken("ws-1", "x".repeat(513))).rejects.toThrow(
      /longer than 512 characters/,
    );
    expect(fromMock).not.toHaveBeenCalled();
  });

  it("trims, stamps and mirrors a saved token", async () => {
    getUserMock.mockResolvedValue({ data: { user: { id: "user-1" } }, error: null } as never);
    const upsert = vi.fn(async () => ({ error: null }));
    fromMock.mockReturnValue({ upsert } as never);

    const saved = await setWorkspaceDeafricaToken("ws-1", "  token-abc  ");

    expect(saved).toBe("token-abc");
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        workspace_id: "ws-1",
        deafrica_token: "token-abc",
        source: "settings_page",
        updated_by: "user-1",
        updated_at: expect.any(String),
      }),
      { onConflict: "workspace_id" },
    );
    expect(localStorage.getItem(DEAFRICA_TOKEN_MIRROR_KEY)).toBe("token-abc");
  });

  it("returns null when the workspace has no token", async () => {
    fromMock.mockReturnValue({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
    } as never);

    await expect(getWorkspaceDeafricaToken("ws-1")).resolves.toBeNull();
  });

  it("clears both the row and the local mirror", async () => {
    localStorage.setItem(DEAFRICA_TOKEN_MIRROR_KEY, "old-token");
    const eq = vi.fn(async () => ({ error: null }));
    fromMock.mockReturnValue({
      // The row holds every secret, so clearing reads it first; with nothing
      // else stored the row itself goes.
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { deafrica_token: "old-token", sliderule_api_key: null, earthdata_token: null }, error: null }) }) }),
      delete: () => ({ eq }),
    } as never);

    await clearWorkspaceDeafricaToken("ws-1");

    expect(eq).toHaveBeenCalledWith("workspace_id", "ws-1");
    expect(localStorage.getItem(DEAFRICA_TOKEN_MIRROR_KEY)).toBeNull();
  });

  it("keeps the row when another secret is still stored", async () => {
    localStorage.setItem(DEAFRICA_TOKEN_MIRROR_KEY, "old-token");
    const eq = vi.fn(async () => ({ error: null }));
    const update = vi.fn(() => ({ eq }));
    fromMock.mockReturnValue({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { deafrica_token: "old-token", sliderule_api_key: "sr-key", earthdata_token: null }, error: null }) }) }),
      update,
    } as never);

    await clearWorkspaceDeafricaToken("ws-1");

    expect(update).toHaveBeenCalledWith({ deafrica_token: null });
    expect(localStorage.getItem(DEAFRICA_TOKEN_MIRROR_KEY)).toBeNull();
  });

  it("saves a geodetic key in its own column and mirror", async () => {
    const upsert = vi.fn(async () => ({ error: null }));
    getUserMock.mockResolvedValue({ data: { user: { id: "user-1" } }, error: null } as never);
    fromMock.mockReturnValue({ upsert } as never);

    await setWorkspaceSecret("ws-1", "sliderule_api_key", "  sr-key-123  ");

    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({ workspace_id: "ws-1", sliderule_api_key: "sr-key-123" }),
      { onConflict: "workspace_id" },
    );
    expect(localStorage.getItem("wb:sliderule-key")).toBe("sr-key-123");
    // The DE Africa mirror is untouched by a different secret.
    expect(localStorage.getItem(DEAFRICA_TOKEN_MIRROR_KEY)).toBeNull();
  });
});
