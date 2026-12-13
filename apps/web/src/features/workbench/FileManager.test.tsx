/**
 * The workspace file manager: folders as a browser, the way a data sandbox puts
 * them — breadcrumb, sortable columns, and the actions on a file.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import FileManager from "./FileManager";
import { formatWhen, sortEntries, workspaceConsoleReference } from "./fileList";
import type { EngineApi } from "./engineApi";
import type { WorkspaceEntry, WorkspaceListing } from "./types";
import { useWorkbenchStore } from "./workbench-store";

const ROOT: WorkspaceListing = {
  path: "",
  parent: null,
  parts: [{ name: "Workspace", path: "" }],
  entries: [
    { name: "external", path: "external", type: "dir", kind: "dir", size_bytes: 0, mtime: 3 },
    { name: "outputs", path: "outputs", type: "dir", kind: "dir", size_bytes: 0, mtime: 2 },
    { name: "raw", path: "raw", type: "dir", kind: "dir", size_bytes: 0, mtime: 1 },
    { name: "scripts", path: "scripts", type: "dir", kind: "dir", size_bytes: 0, mtime: 4 },
  ],
};

const OUTPUTS: WorkspaceListing = {
  path: "outputs",
  parent: "",
  parts: [
    { name: "Workspace", path: "" },
    { name: "outputs", path: "outputs" },
  ],
  entries: [
    { name: "survey", path: "outputs/survey", type: "dir", kind: "dir", size_bytes: 0, mtime: 1_760_000_000 },
    { name: "ndvi.tif", path: "outputs/ndvi.tif", type: "file", kind: "raster", size_bytes: 2_048, mtime: 1_760_000_100 },
    { name: "stats.csv", path: "outputs/stats.csv", type: "file", kind: "table", size_bytes: 1_024, mtime: 1_760_000_200 },
  ],
};

function apiWith(overrides: Partial<Record<string, unknown>> = {}): EngineApi {
  return {
    workspace: vi.fn().mockResolvedValue(ROOT),
    workspaceDownloadUrl: (path: string) => `/ws/download?path=${encodeURIComponent(path)}`,
    newWorkspaceFolder: vi.fn().mockResolvedValue({ status: "created" }),
    renameWorkspaceEntry: vi.fn().mockResolvedValue({ status: "renamed" }),
    deleteWorkspaceEntry: vi.fn().mockResolvedValue({ status: "deleted" }),
    uploadWorkspaceFile: vi.fn().mockResolvedValue({ status: "uploaded" }),
    ...overrides,
  } as unknown as EngineApi;
}

describe("FileManager", () => {
  beforeEach(() => {
    useWorkbenchStore.setState({
      api: null,
      log: [],
      fileManagerOpen: true,
      fileManagerPath: "",
    });
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
  });

  it("opens on the workspace folders with their sizes and times", async () => {
    const workspace = vi.fn().mockResolvedValue(ROOT);
    useWorkbenchStore.setState({ api: apiWith({ workspace }) });
    render(<FileManager />);

    await waitFor(() => expect(screen.getByRole("button", { name: "outputs" })).toBeTruthy());
    expect(workspace).toHaveBeenCalledWith("");
    expect(screen.getByText("Workspace files")).toBeTruthy();
    expect(screen.getByText(/4 entries/)).toBeTruthy();
    for (const folder of ["external", "raw", "scripts"]) {
      expect(screen.getByRole("button", { name: folder })).toBeTruthy();
    }
  });

  it("walks into a folder, and back out with the breadcrumb", async () => {
    const workspace = vi
      .fn()
      .mockResolvedValueOnce(ROOT)
      .mockResolvedValueOnce(OUTPUTS)
      .mockResolvedValueOnce(ROOT);
    useWorkbenchStore.setState({ api: apiWith({ workspace }) });
    render(<FileManager />);

    await waitFor(() => expect(screen.getByRole("button", { name: "outputs" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "outputs" }));

    await waitFor(() => expect(screen.getByText("ndvi.tif")).toBeTruthy());
    expect(workspace).toHaveBeenLastCalledWith("outputs");
    // Folders first, then files, whatever the sort.
    expect(screen.getByRole("button", { name: "survey" })).toBeTruthy();
    expect(screen.getByText("2 KB")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Workspace" }));
    await waitFor(() => expect(workspace).toHaveBeenLastCalledWith(""));
  });

  it("sorts by a column, keeping folders on top", async () => {
    const workspace = vi.fn().mockResolvedValue(OUTPUTS);
    useWorkbenchStore.setState({ api: apiWith({ workspace }), fileManagerPath: "outputs" });
    render(<FileManager />);

    await waitFor(() => expect(screen.getByText("ndvi.tif")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /Size/ }));

    const names = screen
      .getAllByText(/^(survey|ndvi\.tif|stats\.csv)$/)
      .map((node) => node.textContent);
    expect(names).toEqual(["survey", "stats.csv", "ndvi.tif"]);
  });

  it("creates a folder in the folder that is open", async () => {
    const newWorkspaceFolder = vi.fn().mockResolvedValue({ status: "created" });
    useWorkbenchStore.setState({
      api: apiWith({ workspace: vi.fn().mockResolvedValue(OUTPUTS), newWorkspaceFolder }),
      fileManagerPath: "outputs",
    });
    render(<FileManager />);

    await waitFor(() => expect(screen.getByText("ndvi.tif")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    fireEvent.change(screen.getByLabelText("New folder name"), { target: { value: "2024" } });
    fireEvent.keyDown(screen.getByLabelText("New folder name"), { key: "Enter" });

    await waitFor(() => expect(newWorkspaceFolder).toHaveBeenCalledWith("outputs/2024"));
    expect(useWorkbenchStore.getState().log.join("\n")).toContain("folder created: outputs/2024");
  });

  it("renames a file in place", async () => {
    const renameWorkspaceEntry = vi.fn().mockResolvedValue({ status: "renamed" });
    useWorkbenchStore.setState({
      api: apiWith({ workspace: vi.fn().mockResolvedValue(OUTPUTS), renameWorkspaceEntry }),
      fileManagerPath: "outputs",
    });
    render(<FileManager />);

    await waitFor(() => expect(screen.getByText("stats.csv")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Rename stats.csv" }));
    const input = screen.getByLabelText("New name for stats.csv");
    fireEvent.change(input, { target: { value: "site_stats.csv" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() =>
      expect(renameWorkspaceEntry).toHaveBeenCalledWith("outputs/stats.csv", "site_stats.csv"),
    );
  });

  it("asks twice before deleting, and deletes a folder with its contents", async () => {
    const deleteWorkspaceEntry = vi.fn().mockResolvedValue({ status: "deleted" });
    useWorkbenchStore.setState({
      api: apiWith({ workspace: vi.fn().mockResolvedValue(OUTPUTS), deleteWorkspaceEntry }),
      fileManagerPath: "outputs",
    });
    render(<FileManager />);

    await waitFor(() => expect(screen.getByText("ndvi.tif")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Delete ndvi.tif" }));
    expect(deleteWorkspaceEntry).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Confirm delete of ndvi.tif" }));
    await waitFor(() => expect(deleteWorkspaceEntry).toHaveBeenCalledWith("outputs/ndvi.tif", false));

    // A folder goes with everything in it, and says so.
    fireEvent.click(screen.getByRole("button", { name: "Delete survey" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete of survey" }));
    await waitFor(() => expect(deleteWorkspaceEntry).toHaveBeenCalledWith("outputs/survey", true));
  });

  it("uploads into the open folder and files a download link", async () => {
    const uploadWorkspaceFile = vi.fn().mockResolvedValue({ status: "uploaded" });
    useWorkbenchStore.setState({
      api: apiWith({ workspace: vi.fn().mockResolvedValue(OUTPUTS), uploadWorkspaceFile }),
      fileManagerPath: "outputs",
    });
    render(<FileManager />);

    await waitFor(() => expect(screen.getByText("ndvi.tif")).toBeTruthy());
    const input = screen.getByLabelText("Upload files into this folder") as HTMLInputElement;
    const file = new File(["id,name\n1,a\n"], "sites.csv", { type: "text/csv" });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => expect(uploadWorkspaceFile).toHaveBeenCalledWith("outputs", file));
    const download = screen.getByRole("link", { name: "Download ndvi.tif" });
    expect(download.getAttribute("href")).toBe("/ws/download?path=outputs%2Fndvi.tif");
  });

  it("copies the console expression for a file", async () => {
    useWorkbenchStore.setState({
      api: apiWith({ workspace: vi.fn().mockResolvedValue(OUTPUTS) }),
      fileManagerPath: "outputs",
    });
    render(<FileManager />);

    await waitFor(() => expect(screen.getByText("ndvi.tif")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Copy the console path of ndvi.tif" }));
    await waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('cfg.OUT / "ndvi.tif"'),
    );
  });

  it("says why an action was refused instead of failing silently", async () => {
    const newWorkspaceFolder = vi.fn().mockRejectedValue(new Error("/ws/folder → HTTP 409 — outputs/2024 already exists"));
    useWorkbenchStore.setState({
      api: apiWith({ workspace: vi.fn().mockResolvedValue(OUTPUTS), newWorkspaceFolder }),
      fileManagerPath: "outputs",
    });
    render(<FileManager />);

    await waitFor(() => expect(screen.getByText("ndvi.tif")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    fireEvent.change(screen.getByLabelText("New folder name"), { target: { value: "2024" } });
    fireEvent.keyDown(screen.getByLabelText("New folder name"), { key: "Enter" });

    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("already exists"));
  });

  it("closes on Escape", async () => {
    useWorkbenchStore.setState({ api: apiWith() });
    render(<FileManager />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(useWorkbenchStore.getState().fileManagerOpen).toBe(false);
  });
});

describe("fileList for the workspace", () => {
  const entries: WorkspaceEntry[] = [
    { name: "b.tif", path: "outputs/b.tif", type: "file", kind: "raster", size_bytes: 30, mtime: 2 },
    { name: "a.csv", path: "outputs/a.csv", type: "file", kind: "table", size_bytes: 10, mtime: 1 },
    { name: "sub", path: "outputs/sub", type: "dir", kind: "dir", size_bytes: 0, mtime: 3 },
  ];

  it("keeps folders first and honours the column", () => {
    expect(sortEntries(entries, "name", "asc").map((entry) => entry.name)).toEqual(["sub", "a.csv", "b.tif"]);
    expect(sortEntries(entries, "size", "asc").map((entry) => entry.name)).toEqual(["sub", "a.csv", "b.tif"]);
    expect(sortEntries(entries, "size", "desc").map((entry) => entry.name)).toEqual(["sub", "b.tif", "a.csv"]);
    expect(sortEntries(entries, "mtime", "asc").map((entry) => entry.name)).toEqual(["sub", "a.csv", "b.tif"]);
  });

  it("writes the expression for each engine folder, and none for scripts", () => {
    expect(workspaceConsoleReference("outputs/ndvi.tif")).toBe('cfg.OUT / "ndvi.tif"');
    expect(workspaceConsoleReference("outputs/2024/ndvi.tif")).toBe('cfg.OUT / "2024/ndvi.tif"');
    expect(workspaceConsoleReference("raw/scene.tif")).toBe('cfg.RAW / "scene.tif"');
    expect(workspaceConsoleReference("external/user.tif")).toBe('cfg.EXTERNAL / "user.tif"');
    expect(workspaceConsoleReference("scripts/ndvi_check.py")).toBeNull();
    expect(workspaceConsoleReference("outputs")).toBeNull();
  });

  it("shows a modified time, or nothing at all", () => {
    expect(formatWhen(0)).toBe("—");
    expect(formatWhen(Number.NaN)).toBe("—");
    expect(formatWhen(1_760_000_000)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  });
});
