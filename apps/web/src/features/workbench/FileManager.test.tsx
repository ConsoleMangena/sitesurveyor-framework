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

const EXTERNAL: WorkspaceListing = {
  path: "external",
  parent: "",
  parts: [
    { name: "Workspace", path: "" },
    { name: "external", path: "external" },
  ],
  entries: [],
};

const PREVIEWS: WorkspaceListing = {
  path: "outputs",
  parent: "",
  parts: [
    { name: "Workspace", path: "" },
    { name: "outputs", path: "outputs" },
  ],
  entries: [
    { name: "map.png", path: "outputs/map.png", type: "file", kind: "image", size_bytes: 900, mtime: 1_760_000_300 },
    { name: "stats.csv", path: "outputs/stats.csv", type: "file", kind: "table", size_bytes: 1_024, mtime: 1_760_000_200 },
    { name: "notes.md", path: "outputs/notes.md", type: "file", kind: "document", size_bytes: 64, mtime: 1_760_000_100 },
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
    readWorkspaceText: vi.fn().mockResolvedValue({ path: "", text: "", size_bytes: 0 }),
    createWorkspaceText: vi.fn().mockResolvedValue({ status: "created" }),
    saveWorkspaceText: vi.fn().mockResolvedValue({ status: "saved" }),
    moveWorkspaceEntry: vi.fn().mockResolvedValue({ status: "moved" }),
    copyWorkspaceEntry: vi.fn().mockResolvedValue({ status: "copied" }),
    layers: vi.fn().mockResolvedValue([]),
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
      layers: [],
      styles: {},
      revealLayerId: null,
      vectors: [],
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

  it("sorts through the toolbar control, keeping folders on top", async () => {
    const workspace = vi.fn().mockResolvedValue(OUTPUTS);
    useWorkbenchStore.setState({ api: apiWith({ workspace }), fileManagerPath: "outputs" });
    render(<FileManager />);

    await waitFor(() => expect(screen.getByText("ndvi.tif")).toBeTruthy());
    const names = () =>
      screen.getAllByText(/^(survey|ndvi\.tif|stats\.csv)$/).map((node) => node.textContent);

    // Name first, then a click cycles to size, then to modified time.
    expect(names()).toEqual(["survey", "ndvi.tif", "stats.csv"]);
    fireEvent.click(screen.getByRole("button", { name: "Sort by Name" }));
    await waitFor(() => expect(names()).toEqual(["survey", "stats.csv", "ndvi.tif"]));
    expect(screen.getByRole("button", { name: "Sort by Size" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sort by Size" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Sort by Modified" })).toBeTruthy());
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

  it("moves a file into the folder you walk to", async () => {
    const moveWorkspaceEntry = vi.fn().mockResolvedValue({ status: "moved" });
    const workspace = vi
      .fn()
      .mockImplementation((target: string) =>
        Promise.resolve(target === "outputs" ? OUTPUTS : target === "external" ? EXTERNAL : ROOT),
      );
    useWorkbenchStore.setState({
      api: apiWith({ workspace, moveWorkspaceEntry }),
      fileManagerPath: "outputs",
    });
    render(<FileManager />);

    await waitFor(() => expect(screen.getByText("ndvi.tif")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Move ndvi.tif" }));
    expect(screen.getByRole("button", { name: "Cancel the transfer" })).toBeTruthy();

    // Walk to another folder, then land the file there.
    fireEvent.click(screen.getByRole("button", { name: "Workspace" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "external" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "external" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Confirm move here" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Confirm move here" }));

    await waitFor(() => expect(moveWorkspaceEntry).toHaveBeenCalledWith("outputs/ndvi.tif", "external"));
    expect(useWorkbenchStore.getState().log.join("\n")).toContain("moved outputs/ndvi.tif → external");
  });

  it("copies instead of moving when that is what was asked", async () => {
    const copyWorkspaceEntry = vi.fn().mockResolvedValue({ status: "copied" });
    useWorkbenchStore.setState({
      api: apiWith({ workspace: vi.fn().mockResolvedValue(OUTPUTS), copyWorkspaceEntry }),
      fileManagerPath: "outputs",
    });
    render(<FileManager />);

    await waitFor(() => expect(screen.getByText("stats.csv")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Copy stats.csv" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm copy here" }));
    await waitFor(() => expect(copyWorkspaceEntry).toHaveBeenCalledWith("outputs/stats.csv", "outputs"));

    // Cancelling leaves nothing behind.
    fireEvent.click(screen.getByRole("button", { name: "Copy stats.csv" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel the transfer" }));
    expect(screen.queryByRole("button", { name: "Cancel the transfer" })).toBeNull();
    expect(copyWorkspaceEntry).toHaveBeenCalledTimes(1);
  });

  it("creates a text file, opens it, and saves what was typed", async () => {
    const createWorkspaceText = vi.fn().mockResolvedValue({ status: "created" });
    const saveWorkspaceText = vi.fn().mockResolvedValue({ status: "saved" });
    useWorkbenchStore.setState({
      api: apiWith({ workspace: vi.fn().mockResolvedValue(OUTPUTS), createWorkspaceText, saveWorkspaceText }),
      fileManagerPath: "outputs",
    });
    render(<FileManager />);

    await waitFor(() => expect(screen.getByText("ndvi.tif")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "New file" }));
    const name = screen.getByLabelText("New file name");
    fireEvent.change(name, { target: { value: "notes.md" } });
    fireEvent.keyDown(name, { key: "Enter" });

    await waitFor(() => expect(createWorkspaceText).toHaveBeenCalledWith("outputs/notes.md", ""));
    const editor = (await screen.findByLabelText("Contents of outputs/notes.md")) as HTMLTextAreaElement;
    expect(editor.value).toBe("");
    fireEvent.change(editor, { target: { value: "# Gweru site\nsoil is sandy\n" } });
    fireEvent.click(screen.getByRole("button", { name: "Save the file" }));

    await waitFor(() =>
      expect(saveWorkspaceText).toHaveBeenCalledWith("outputs/notes.md", "# Gweru site\nsoil is sandy\n"),
    );
  });

  it("previews a text file and a table without downloading them", async () => {
    const readWorkspaceText = vi.fn().mockImplementation((target: string) =>
      Promise.resolve({
        path: target,
        size_bytes: 20,
        text: target.endsWith(".csv") ? "metric,value\nndvi_mean,0.42\n" : "print('hello')\n",
      }),
    );
    useWorkbenchStore.setState({
      api: apiWith({ workspace: vi.fn().mockResolvedValue(PREVIEWS), readWorkspaceText }),
      fileManagerPath: "outputs",
    });
    render(<FileManager />);

    await waitFor(() => expect(screen.getByText("stats.csv")).toBeTruthy());
    fireEvent.click(screen.getByText("stats.csv"));
    await waitFor(() => expect(screen.getByText("ndvi_mean")).toBeTruthy());
    expect(screen.getByText("metric")).toBeTruthy();

    fireEvent.click(screen.getByText("notes.md"));
    await waitFor(() => expect(screen.getByText(/print\('hello'\)/)).toBeTruthy());
    // The pane says what it is looking at, including the console expression.
    expect(screen.getByText('cfg.OUT / "notes.md"')).toBeTruthy();
  });

  it("previews an image from the workspace and hands a raster to the tree", async () => {
    const layers = vi.fn().mockResolvedValue([
      {
        id: "output__ndvi.tif",
        name: "ndvi.tif",
        group: "output",
        path: "C:/ws/outputs/ndvi.tif",
        crs: "EPSG:4326",
        bounds_wgs84: [30, -19.6, 30.1, -19.4],
        width: 8,
        height: 8,
        count: 1,
        bands: ["1"],
        dtype: "float32",
        nodata: null,
        suggested_cmap: "viridis",
        size_bytes: 2_048,
        mtime: 1,
      },
    ]);
    const mixed = { ...PREVIEWS, entries: [...OUTPUTS.entries, ...PREVIEWS.entries] };
    useWorkbenchStore.setState({
      api: apiWith({ workspace: vi.fn().mockResolvedValue(mixed), layers }),
      fileManagerPath: "outputs",
    });
    render(<FileManager />);

    await waitFor(() => expect(screen.getByText("map.png")).toBeTruthy());
    fireEvent.click(screen.getByText("map.png"));
    const image = screen.getByRole("img", { name: "map.png" });
    expect(image.getAttribute("src")).toBe("/ws/download?path=outputs%2Fmap.png");

    fireEvent.click(screen.getByText("ndvi.tif"));
    fireEvent.click(screen.getByRole("button", { name: "Show in layers" }));
    await waitFor(() =>
      expect(useWorkbenchStore.getState().revealLayerId).toBe("output__ndvi.tif"),
    );
    expect(useWorkbenchStore.getState().styles["output__ndvi.tif"].visible).toBe(true);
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

  it("covers the map, which paints its own chrome up to z-index 1000", async () => {
    useWorkbenchStore.setState({ api: apiWith() });
    render(<FileManager />);

    // The panel is a page-level overlay over a Leaflet map whose controls sit at
    // 1000: at the old z-50 the map drew straight through it.
    const overlay = screen.getByRole("dialog").parentElement;
    expect(overlay?.className).toContain("z-[3000]");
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
