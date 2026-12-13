/**
 * The Files panel shows two places a file can be: this disk, and the archive.
 *
 * The second half matters after a redeploy — the disk is empty and the survey's
 * rasters are in Storage. Restoring one has to reach the engine's folder, and
 * on a desktop sidecar the engine cannot fetch from Storage itself, so the
 * bytes take the long way round: signed URL, then an upload into the folder.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import ArchiveSection from "./ArchiveSection";
import { artifactDownloadUrl, listArchivedArtifacts } from "@/lib/repositories/artifacts";
import type { EngineApi } from "./engineApi";

vi.mock("@/lib/repositories/artifacts", () => ({
  listArchivedArtifacts: vi.fn(),
  artifactDownloadUrl: vi.fn(),
}));

const WORKSPACE = "11111111-1111-4111-8111-111111111111";

const ITEM = {
  id: "row-1",
  path: `${WORKSPACE}/raw/19.50S_29.85E/fd44f8a7/dem.tif`,
  name: "dem.tif",
  kind: "raw" as const,
  site_slug: "19.50S_29.85E",
  cache_key: "fd44f8a7",
  bytes: 2048,
  content_type: "image/tiff",
  coverage: "dem_cog_30m",
  created_at: "2027-01-06T00:00:00Z",
};

function apiWith(restore = vi.fn(), uploadWorkspaceFile = vi.fn()) {
  return {
    api: { restoreArtifact: restore, uploadWorkspaceFile } as unknown as EngineApi,
    restore,
    uploadWorkspaceFile,
  };
}

function renderSection(api: EngineApi | null, workspaceId: string | null = WORKSPACE) {
  const onRestored = vi.fn();
  const onNote = vi.fn();
  render(
    <ArchiveSection
      api={api}
      workspaceId={workspaceId}
      onRestored={onRestored}
      onNote={onNote}
    />,
  );
  return { onRestored, onNote };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listArchivedArtifacts).mockResolvedValue([ITEM]);
});

describe("ArchiveSection", () => {
  it("lists what the workspace holds in Storage", async () => {
    renderSection(apiWith().api);

    expect(await screen.findByText("dem.tif")).toBeInTheDocument();
    expect(screen.getByText("input")).toBeInTheDocument();
    expect(listArchivedArtifacts).toHaveBeenCalledWith(WORKSPACE);
  });

  it("says nothing when nobody is signed in to a workspace", async () => {
    const { container } = render(
      <ArchiveSection api={apiWith().api} workspaceId={null} onRestored={vi.fn()} onNote={vi.fn()} />,
    );

    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(listArchivedArtifacts).not.toHaveBeenCalled();
  });

  it("says nothing when the archive is empty", async () => {
    vi.mocked(listArchivedArtifacts).mockResolvedValue([]);
    const { container } = render(
      <ArchiveSection
        api={apiWith().api}
        workspaceId={WORKSPACE}
        onRestored={vi.fn()}
        onNote={vi.fn()}
      />,
    );

    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("asks the engine to restore when it can reach Storage itself", async () => {
    const restore = vi.fn().mockResolvedValue({
      name: "dem.tif",
      path: "C:/ws/data/raw/19.50S_29.85E_x/dem.tif",
      bytes: 2048,
    });
    const { onRestored, onNote } = renderSection(apiWith(restore).api);

    fireEvent.click(await screen.findByRole("button", { name: /Restore dem.tif/ }));

    await waitFor(() => expect(restore).toHaveBeenCalledWith(ITEM.path));
    expect(onNote).toHaveBeenCalledWith(expect.stringContaining("C:/ws/data/raw/19.50S_29.85E_x/dem.tif"));
    expect(onRestored).toHaveBeenCalled();
  });

  it("brings the bytes down itself when the engine has no platform (desktop)", async () => {
    const restore = vi.fn().mockRejectedValue(new Error("/artifacts/restore → HTTP 404"));
    const uploadWorkspaceFile = vi.fn().mockResolvedValue({});
    vi.mocked(artifactDownloadUrl).mockResolvedValue("https://storage.test/sign/dem.tif");
    // The component reads `ok`, `status` and `blob()` and nothing else, so a stub
    // shaped like that is enough — and it cannot fail on a Response implementation.
    const fetchStub = vi.fn(async () => ({
      ok: true,
      status: 200,
      blob: async () => new Blob([new Uint8Array(16)], { type: "image/tiff" }),
    }));
    vi.stubGlobal("fetch", fetchStub);
    const { onRestored, onNote } = renderSection(apiWith(restore, uploadWorkspaceFile).api);

    fireEvent.click(await screen.findByRole("button", { name: /Restore dem.tif/ }));

    await waitFor(() => expect(uploadWorkspaceFile).toHaveBeenCalled(), { timeout: 5_000 });
    // The signed URL is how the bytes are reached, not the raw path.
    expect(fetchStub).toHaveBeenCalledWith("https://storage.test/sign/dem.tif");
    // A raw coverage belongs in the folder a fetch reads, not in outputs.
    expect(uploadWorkspaceFile.mock.calls[0][0]).toBe("raw");
    expect((uploadWorkspaceFile.mock.calls[0][1] as File).name).toBe("dem.tif");
    expect(onNote).toHaveBeenCalledWith(expect.stringContaining("raw/dem.tif"));
    expect(onRestored).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("turns a failed restore into a log line, not a crash", async () => {
    const restore = vi.fn().mockRejectedValue(new Error("nope"));
    vi.mocked(artifactDownloadUrl).mockRejectedValue(new Error("signed url refused"));
    const { onNote } = renderSection(apiWith(restore).api);

    fireEvent.click(await screen.findByRole("button", { name: /Restore dem.tif/ }));

    await waitFor(() => expect(onNote).toHaveBeenCalledWith(expect.stringContaining("could not restore dem.tif")));
  });
});
