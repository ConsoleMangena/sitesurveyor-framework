/**
 * The editor's code surface: the active document in CodeMirror, the toolbar
 * that acts on it, the run path and the status bar. CodeMirror itself is
 * exercised lightly (it renders in jsdom well enough to type into); the
 * documents underneath are the store's, covered by scriptStore.test.ts, and
 * the explorer beside the editor by ScriptExplorer.test.tsx.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { EngineApi } from "./engineApi";
import { runScript } from "./engineApi";
import type { EngineHealth } from "./types";
import ScriptEditor from "./ScriptEditor";
import { saveScriptSession } from "./scriptEditorModel";
import { useScriptStore } from "./scriptStore";
import { SNIPPETS, snippetByName } from "./snippets";
import { useWorkbenchStore } from "./workbench-store";
import { useWorkspaceLayout } from "./workspaceLayout";

// runScript shells out to the desktop, which jsdom is not; the keymap tests
// only need to see it called with the active path.
vi.mock("./engineApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engineApi")>();
  return { ...actual, runScript: vi.fn(async (path: string) => `${path} ran`) };
});

// CodeMirror measures text through Range rects, which jsdom does not
// implement; an empty list is the honest answer for a headless layout.
if (typeof Range !== "undefined" && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
}

function fakeApi() {
  // A tiny in-memory workspace, so a file created during a test reads back
  // with the text it was created with.
  const files = new Map<string, string>([
    ["scripts/alpha.rs", "fn main() {}\n"],
    ["scripts/src/bin/analyse.rs", "fn main() {}\n"],
  ]);
  const entry = (path: string) => ({
    name: path.split("/").pop(),
    path,
    type: "file" as const,
    kind: "other" as const,
    size_bytes: 12,
    mtime: 0,
  });
  return {
    listWorkspaceDir: vi.fn(async (dir: string) => ({
      path: dir,
      entries:
        dir === "scripts"
          ? [entry("scripts/alpha.rs")]
          : dir === "scripts/src/bin"
            ? [entry("scripts/src/bin/analyse.rs")]
            : [],
    })),
    readWorkspaceText: vi.fn(async (path: string) => ({
      path,
      text: files.get(path) ?? "",
      size_bytes: 13,
      mtime: 0,
    })),
    saveWorkspaceText: vi.fn(async (path: string, text: string) => {
      files.set(path, text);
      return {};
    }),
    createWorkspaceText: vi.fn(async (path: string, text: string) => {
      if (files.has(path)) throw new Error(`HTTP 409: ${path} already exists`);
      files.set(path, text);
      return {};
    }),
    deleteWorkspaceEntry: vi.fn(async () => ({})),
  };
}

type FakeApi = ReturnType<typeof fakeApi>;

const apiOf = () => useWorkbenchStore.getState().api as unknown as FakeApi;

/** Open a document the way the explorer and the tab strip do. */
async function openScript(path: string) {
  await act(async () => {
    await useScriptStore.getState().openScript(path);
  });
}

const editorContent = (container: HTMLElement) =>
  container.querySelector(".cm-content") as HTMLElement;

describe("ScriptEditor", () => {
  // The script session is restored by the page now — the editor only mounts on
  // its own screen — so the arrange step restores it the way the page would.
  beforeEach(async () => {
    localStorage.clear();
    vi.mocked(runScript).mockClear();
    useWorkbenchStore.setState({
      connection: "ready",
      api: fakeApi() as unknown as EngineApi,
      log: [],
      logSources: [],
      aoiDefined: false,
      aoiPolygon: null,
      health: null,
    });
    useScriptStore.setState({ scripts: [], tabs: [], activePath: null, draft: null });
    useWorkspaceLayout.setState({ sidebarView: "layers", sidebarOpen: false });
    await useScriptStore.getState().restoreSession();
  });

  it("shows the empty state and disables every action with no script open", async () => {
    render(<ScriptEditor />);

    expect(screen.getByText("No script open")).toBeTruthy();
    expect(screen.getByText("no file open")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Insert AOI/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^Save/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^Run/ })).toBeDisabled();
    expect(screen.getByLabelText("Snippets")).toBeDisabled();
    await waitFor(() => expect(useScriptStore.getState().scripts.length).toBe(2));
  });

  it("binds the active document, tracks an edit as unsaved and saves it", async () => {
    const user = userEvent.setup();
    const api = apiOf();
    await openScript("scripts/alpha.rs");
    const { container } = render(<ScriptEditor />);

    expect(screen.getByText("scripts/alpha.rs")).toBeTruthy();
    expect(screen.getByText("Saved")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Save/ })).toBeDisabled();

    const content = editorContent(container);
    expect(content).toBeTruthy();
    await user.click(content);
    await user.type(content, "x");

    await waitFor(() => expect(screen.getByText("Unsaved")).toBeTruthy());
    const saveButton = screen.getByRole("button", { name: /^Save/ });
    expect(saveButton).toBeEnabled();
    await user.click(saveButton);

    await waitFor(() =>
      expect(api.saveWorkspaceText).toHaveBeenCalledWith(
        "scripts/alpha.rs",
        expect.stringContaining("x"),
      ),
    );
    await waitFor(() => expect(screen.getByText("Saved")).toBeTruthy());
    expect(screen.getByText("saved scripts/alpha.rs")).toBeTruthy();
  });

  it("saves the buffer with Ctrl+S, like the Save button", async () => {
    const user = userEvent.setup();
    const api = apiOf();
    await openScript("scripts/alpha.rs");
    const { container } = render(<ScriptEditor />);

    const content = editorContent(container);
    await user.click(content);
    await user.type(content, "x");
    await waitFor(() => expect(screen.getByText("Unsaved")).toBeTruthy());

    // CodeMirror's keymap listens for keydown on its content DOM; jsdom focus
    // after a synthetic click is unreliable, so dispatch the chord directly.
    fireEvent.keyDown(content, { key: "s", code: "KeyS", ctrlKey: true, keyCode: 83 });

    await waitFor(() => expect(api.saveWorkspaceText).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText("Saved")).toBeTruthy());
  });

  it("increases the editor font size and persists the preference", async () => {
    const user = userEvent.setup();
    await openScript("scripts/alpha.rs");
    const { container } = render(<ScriptEditor />);

    await user.click(screen.getByRole("button", { name: "Increase font size" }));

    const wrapper = container.querySelector(".sb-script-editor") as HTMLElement;
    expect(wrapper.style.getPropertyValue("--sb-editor-font-size")).toBe("13px");
    expect(JSON.parse(localStorage.getItem("sb:script-editor-prefs") ?? "{}")).toMatchObject({
      fontSize: 13,
    });
  });

  it("restores an unsaved buffer after a refresh, still marked unsaved", async () => {
    // What the editor wrote to localStorage before the page reloaded:
    // alpha.rs was open with edits that never reached the workspace.
    saveScriptSession({
      openPaths: ["scripts/alpha.rs"],
      activePath: "scripts/alpha.rs",
      dirtyBuffers: { "scripts/alpha.rs": "fn main() { /* unsaved work */ }\n" },
      draft: null,
    });
    // What the page does on the way in: reopen the stored session.
    await useScriptStore.getState().restoreSession();
    const { container } = render(<ScriptEditor />);

    expect(await screen.findByText("Unsaved")).toBeTruthy();
    expect(screen.getByText("scripts/alpha.rs")).toBeTruthy();
    expect(editorContent(container).textContent).toContain("unsaved work");
    expect(screen.getByRole("button", { name: /^Save/ })).toBeEnabled();
  });

  it("keeps unsaved edits across unmount and remount (the screen trip)", async () => {
    const user = userEvent.setup();
    await openScript("scripts/alpha.rs");
    const first = render(<ScriptEditor />);

    const content = editorContent(first.container);
    await user.click(content);
    await user.type(content, "x");
    await waitFor(() => expect(screen.getByText("Unsaved")).toBeTruthy());
    first.unmount();

    const second = render(<ScriptEditor />);
    expect(await screen.findByText("Unsaved")).toBeTruthy();
    expect(screen.getByText("scripts/alpha.rs")).toBeTruthy();
    expect(editorContent(second.container).textContent).toContain("x");
  });

  it("shows the AOI summary and inserts the AOI snippet at the cursor", async () => {
    const user = userEvent.setup();
    useWorkbenchStore.setState({
      aoiDefined: true,
      aoiPolygon: [
        [29.3, -20],
        [30.35, -20],
        [30.35, -18.95],
        [29.3, -18.95],
      ],
      health: { aoi: { lat: -19.5, lon: 29.85, half_deg: 0.12 } } as unknown as EngineHealth,
    });
    await openScript("scripts/alpha.rs");
    const { container } = render(<ScriptEditor />);

    // The current AOI is summarised next to the button.
    expect(screen.getByText(/4-point ring · aoi\.geojson/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Insert AOI/ }));
    await waitFor(() =>
      expect(editorContent(container).textContent).toContain(
        'std::fs::read_to_string("aoi.geojson")',
      ),
    );
  });

  it("hides the AOI summary when no AOI is defined, and disables Insert AOI with no script open", async () => {
    render(<ScriptEditor />);

    // No AOI in the store: the toolbar says nothing about aoi.geojson.
    expect(screen.queryByText(/aoi\.geojson/)).toBeNull();
    // With no script open there is nowhere to paste the snippet.
    expect(screen.getByRole("button", { name: /Insert AOI/ })).toBeDisabled();
    await waitFor(() => expect(useScriptStore.getState().scripts.length).toBe(2));
  });

  it("offers every snippet in the Snippets menu, disabled with no script open", async () => {
    render(<ScriptEditor />);

    const menu = screen.getByLabelText("Snippets") as HTMLSelectElement;
    expect(menu).toBeDisabled();
    const offered = Array.from(menu.options)
      .map((option) => option.value)
      .filter((value) => value !== "");
    expect(offered).toEqual(SNIPPETS.map((snippet) => snippet.name));
    await waitFor(() => expect(useScriptStore.getState().scripts.length).toBe(2));
  });

  it("inserts the chosen snippet's code at the caret", async () => {
    const user = userEvent.setup();
    await openScript("scripts/alpha.rs");
    const { container } = render(<ScriptEditor />);

    const content = editorContent(container);
    await user.click(content);

    const name = "Workspace listing";
    await user.selectOptions(screen.getByLabelText("Snippets"), name);
    expect(snippetByName(name)).toBeDefined();
    await waitFor(() =>
      expect(editorContent(container).textContent).toContain('for dir in ["data/raw", "data/external", "outputs", "scripts/src/bin"]'),
    );
    // The menu resets so the same snippet can be inserted again.
    expect((screen.getByLabelText("Snippets") as HTMLSelectElement).value).toBe("");
  });

  it("turns a Cargo-only snippet picked on a single file into a new Cargo bin", async () => {
    const user = userEvent.setup();
    const api = apiOf();
    await openScript("scripts/alpha.rs");
    const { container } = render(<ScriptEditor />);

    // alpha.rs is scripts/alpha.rs — compiled with bare rustc (std only), so
    // a template using tiff must not be pasted into it; it becomes a bin.
    await user.selectOptions(screen.getByLabelText("Snippets"), "DEM stats");

    await waitFor(() =>
      expect(api.createWorkspaceText).toHaveBeenCalledWith(
        "scripts/src/bin/dem_stats.rs",
        expect.stringContaining("tiff::decoder"),
      ),
    );
    // The new bin is opened, and the snippet is its content.
    await waitFor(() =>
      expect(useScriptStore.getState().activePath).toBe("scripts/src/bin/dem_stats.rs"),
    );
    await waitFor(() =>
      expect(editorContent(container).textContent).toContain("tiff::decoder"),
    );
    expect(screen.getByText(/created scripts\/src\/bin\/dem_stats\.rs/)).toBeTruthy();
  });

  it("inserts a Cargo-only snippet into a Cargo bin tab", async () => {
    const user = userEvent.setup();
    await openScript("scripts/src/bin/analyse.rs");
    const { container } = render(<ScriptEditor />);

    const content = editorContent(container);
    await user.click(content);

    // analyse.rs is scripts/src/bin/analyse.rs — compiled with the seeded
    // Cargo project, so the tiff crate resolves.
    await user.selectOptions(screen.getByLabelText("Snippets"), "DEM stats");
    await waitFor(() =>
      expect(editorContent(container).textContent).toContain("tiff::decoder"),
    );
  });

  it("brands the status bar with the Rust logo", async () => {
    render(<ScriptEditor />);

    expect(screen.getByRole("img", { name: "Rust" })).toBeTruthy();
    expect(screen.getByText("Rust")).toBeTruthy();
    await waitFor(() => expect(useScriptStore.getState().scripts.length).toBe(2));
  });

  it("runs the active script with Ctrl+Enter, like the Run button", async () => {
    const user = userEvent.setup();
    const runScriptMock = vi.mocked(runScript);
    await openScript("scripts/alpha.rs");
    const { container } = render(<ScriptEditor />);

    // The status bar advertises the shortcut.
    expect(screen.getByText("Ctrl+Enter to run")).toBeTruthy();

    const content = editorContent(container);
    await user.click(content);
    fireEvent.keyDown(content, { key: "Enter", code: "Enter", ctrlKey: true, keyCode: 13 });

    await waitFor(() => expect(runScriptMock).toHaveBeenCalledTimes(1));
    expect(runScriptMock.mock.calls[0][0]).toBe("scripts/alpha.rs");
    expect(typeof runScriptMock.mock.calls[0][1]).toBe("function");
  });

  it("saves a dirty buffer before running, and reports the summary", async () => {
    const user = userEvent.setup();
    const api = apiOf();
    const onShowLog = vi.fn();
    await openScript("scripts/alpha.rs");
    const { container } = render(<ScriptEditor onShowLog={onShowLog} />);

    const content = editorContent(container);
    await user.click(content);
    await user.type(content, "x");
    await waitFor(() => expect(screen.getByText("Unsaved")).toBeTruthy());

    await user.click(screen.getByRole("button", { name: /^Run/ }));

    await waitFor(() => expect(api.saveWorkspaceText).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("scripts/alpha.rs ran")).toBeTruthy();
    // The buffer is saved, so the status bar is back to "Saved".
    expect(screen.getByText("Saved")).toBeTruthy();
    expect(onShowLog).toHaveBeenCalled();
  });

  it("shows the reason a failed run gives, and appends it to the log", async () => {
    const user = userEvent.setup();
    vi.mocked(runScript).mockRejectedValueOnce(new Error("rustc: not installed"));
    await openScript("scripts/alpha.rs");
    render(<ScriptEditor />);

    await user.click(screen.getByRole("button", { name: /^Run/ }));

    const message = await screen.findByText("rustc: not installed");
    expect(message.className).toContain("text-destructive");
    expect(useWorkbenchStore.getState().log).toContain("!! rustc: not installed");
  });

  it("starts a new script from the empty state by revealing the explorer", async () => {
    const user = userEvent.setup();
    render(<ScriptEditor />);

    await user.click(screen.getByRole("button", { name: /New script/ }));

    // The name is typed in the explorer, which is a sidebar view now.
    expect(useScriptStore.getState().draft).toEqual({ kind: "single", name: "" });
    expect(useWorkspaceLayout.getState().sidebarView).toBe("explorer");
    expect(useWorkspaceLayout.getState().sidebarOpen).toBe(true);
  });
});
