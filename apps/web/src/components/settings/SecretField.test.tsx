/**
 * A Secrets field: the value is saved to the workspace, proven by a read-back,
 * and a write that did not stick never reads as saved.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { SecretField } from "./SecretField";
import {
  clearWorkspaceSecret,
  getWorkspaceSecret,
  setWorkspaceSecret,
} from "../../lib/repositories/workspaceSettings.ts";

vi.mock("../../lib/repositories/workspaceSettings.ts", () => ({
  getWorkspaceSecret: vi.fn(async () => null),
  setWorkspaceSecret: vi.fn(async (_id: string, _key: string, value: string) => value.trim()),
  clearWorkspaceSecret: vi.fn(async () => undefined),
}));

function renderField() {
  render(
    <SecretField
      secretKey="sliderule_api_key"
      label="SlideRule API key"
      effect="ICESat-2 cross-checks use it."
      where="Free from slideruleearth.io."
      workspaceId="workspace-1"
      canManage
    />,
  );
}

describe("SecretField", () => {
  beforeEach(() => {
    vi.mocked(getWorkspaceSecret).mockReset().mockResolvedValue(null);
    vi.mocked(setWorkspaceSecret).mockReset().mockImplementation(async (_id, _key, value) => value.trim());
    vi.mocked(clearWorkspaceSecret).mockReset().mockResolvedValue(undefined);
  });

  it("saves the key, proves it was stored, and says so", async () => {
    renderField();
    await userEvent.type(await screen.findByLabelText("SlideRule API key"), "sr-key-123");
    vi.mocked(getWorkspaceSecret).mockResolvedValue("sr-key-123");

    await userEvent.click(screen.getByRole("button", { name: "Save SlideRule API key" }));

    expect(setWorkspaceSecret).toHaveBeenCalledWith("workspace-1", "sliderule_api_key", "sr-key-123");
    expect(await screen.findByText(/Saved — ICESat-2 cross-checks use it\./)).toBeTruthy();
  });

  it("does not claim success when the value cannot be read back", async () => {
    renderField();
    await userEvent.type(await screen.findByLabelText("SlideRule API key"), "sr-key-123");

    await userEvent.click(screen.getByRole("button", { name: "Save SlideRule API key" }));

    expect(await screen.findByText(/could not be read back/)).toBeTruthy();
    expect(screen.queryByText(/Saved —/)).toBeNull();
  });

  it("offers Clear only once a key is stored", async () => {
    vi.mocked(getWorkspaceSecret).mockResolvedValue("already-there");
    renderField();

    const clear = await screen.findByRole("button", { name: "Clear SlideRule API key" });
    await userEvent.click(clear);

    expect(clearWorkspaceSecret).toHaveBeenCalledWith("workspace-1", "sliderule_api_key");
    expect(await screen.findByText(/Cleared/)).toBeTruthy();
  });

  it("keeps the field disabled for members who cannot manage the workspace", async () => {
    render(
      <SecretField
        secretKey="earthdata_token"
        label="NASA Earthdata token"
        effect="SWOT readings use it."
        where="Free from urs.earthdata.nasa.gov."
        workspaceId="workspace-1"
        canManage={false}
      />,
    );

    expect(await screen.findByLabelText("NASA Earthdata token")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Save NASA Earthdata token" })).toBeDisabled();
  });
});
