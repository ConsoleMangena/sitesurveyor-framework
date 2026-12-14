/**
 * The script editor chrome: explorer groups, open tabs, dirty state and
 * the status bar. CodeMirror itself is exercised lightly (it renders in
 * jsdom well enough to type into); the editing model underneath is covered
 * by scriptEditorModel.test.ts.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { EngineApi } from "./engineApi";
import { runScript } from "./engineApi";
import type { EngineHealth } from "./types";
import ScriptEditor from "./ScriptEditor";
import { saveScriptSession } from "./scriptEditorModel";
import { SNIPPETS, snippetByName } from "./snippets";
import { useWorkbenchStore } from "./workbench-store";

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

describe("ScriptEditor", () => {
  beforeEach(() => {
    localStorage.clear();
    useWorkbenchStore.setState({
      connection: "ready",
      api: fakeApi() as unknown as EngineApi,
      log: [],
      aoiDefined: false,
      aoiPolygon: null,
      health: null,
    });
  });

  it("lists single-file scripts and Cargo bins in the explorer", async () => {
    render(<ScriptEditor />);
    expect(await screen.findByRole("button", { name: "alpha.rs" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "analyse.rs" })).toBeTruthy();
    expect(screen.getByText("no file open")).toBeTruthy();
  });

  it("opens a script into a tab, tracks edits as unsaved, and saves", async () => {
    const user = userEvent.setup();
    const api = useWorkbenchStore.getState().api as unknown as ReturnType<typeof fakeApi>;
    const { container } = render(<ScriptEditor />);

    await user.click(await screen.findByRole("button", { name: "alpha.rs" }));
    const tab = await screen.findByRole("tab", { name: "alpha.rs" });
    expect(tab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("Saved")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Save/ })).toBeDisabled();

    const content = container.querySelector(".cm-content") as HTMLElement;
    expect(content).toBeTruthy();
    await user.click(content);
    await user.type(content, "x");

    await waitFor(() => expect(screen.getByText("Unsaved")).toBeTruthy());
    const saveButton = screen.getByRole("button", { name: /^Save/ });
    expect(saveButton).toBeEnabled();
    await user.click(saveButton);
    await waitFor(() => expect(api.saveWorkspaceText).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText("Saved")).toBeTruthy());
  });

  it("increases the editor font size and persists the preference", async () => {
    const user = userEvent.setup();
    const { container } = render(<ScriptEditor />);
    await user.click(await screen.findByRole("button", { name: "alpha.rs" }));
    await screen.findByRole("tab", { name: "alpha.rs" });
    await user.click(screen.getByRole("button", { name: "Increase font size" }));
    const wrapper = container.querySelector(".sb-script-editor") as HTMLElement;
    expect(wrapper.style.getPropertyValue("--sb-editor-font-size")).toBe("13px");
    expect(JSON.parse(localStorage.getItem("sb:script-editor-prefs") ?? "{}")).toMatchObject({
      fontSize: 13,
    });
  });

  it("collapses the explorer from the toolbar", async () => {
    const user = userEvent.setup();
    render(<ScriptEditor />);
    await screen.findByRole("button", { name: "alpha.rs" });
    const toggle = screen.getByRole("button", { name: "Toggle script explorer" });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    await user.click(toggle);
    await waitFor(() => expect(screen.queryByRole("button", { name: "alpha.rs" })).toBeNull());
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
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
    const { container } = render(<ScriptEditor />);

    expect(await screen.findByText("Unsaved")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "alpha.rs" }).getAttribute("aria-selected")).toBe("true");
    expect(container.querySelector(".cm-content")?.textContent).toContain("unsaved work");
    expect(screen.getByRole("button", { name: /^Save/ })).toBeEnabled();
  });

  it("restores a half-typed new-script name after a refresh", async () => {
    saveScriptSession({
      openPaths: [],
      activePath: null,
      dirtyBuffers: {},
      draft: { kind: "cargo", name: "half-typed" },
    });
    render(<ScriptEditor />);
    const input = (await screen.findByLabelText("New script name")) as HTMLInputElement;
    expect(input.value).toBe("half-typed");
  });

  it("keeps unsaved edits across unmount and remount (the Log-tab trip)", async () => {
    const user = userEvent.setup();
    const first = render(<ScriptEditor />);
    await user.click(await screen.findByRole("button", { name: "alpha.rs" }));
    const content = first.container.querySelector(".cm-content") as HTMLElement;
    await user.click(content);
    await user.type(content, "x");
    await waitFor(() => expect(screen.getByText("Unsaved")).toBeTruthy());
    first.unmount();

    render(<ScriptEditor />);
    expect(await screen.findByText("Unsaved")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "alpha.rs" }).getAttribute("aria-selected")).toBe("true");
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
    const { container } = render(<ScriptEditor />);
    await user.click(await screen.findByRole("button", { name: "alpha.rs" }));
    await screen.findByRole("tab", { name: "alpha.rs" });

    // The current AOI is summarised next to the button.
    expect(screen.getByText(/4-point ring · aoi\.geojson/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Insert AOI/ }));
    await waitFor(() =>
      expect(container.querySelector(".cm-content")?.textContent).toContain(
        'std::fs::read_to_string("aoi.geojson")',
      ),
    );
  });

  it("hides the AOI summary when no AOI is defined, and disables Insert AOI with no script open", async () => {
    render(<ScriptEditor />);
    await screen.findByRole("button", { name: "alpha.rs" });
    // No AOI in the store: the toolbar says nothing about aoi.geojson.
    expect(screen.queryByText(/aoi\.geojson/)).toBeNull();
    // With no script open there is nowhere to paste the snippet.
    expect(screen.getByRole("button", { name: /Insert AOI/ })).toBeDisabled();
  });

  it("offers every snippet in the Snippets menu, disabled with no script open", async () => {
    render(<ScriptEditor />);
    await screen.findByRole("button", { name: "alpha.rs" });
    const menu = screen.getByLabelText("Snippets") as HTMLSelectElement;
    expect(menu).toBeDisabled();
    const offered = Array.from(menu.options)
      .map((option) => option.value)
      .filter((value) => value !== "");
    expect(offered).toEqual(SNIPPETS.map((snippet) => snippet.name));
  });

  it("inserts the chosen snippet's code at the caret", async () => {
    const user = userEvent.setup();
    const { container } = render(<ScriptEditor />);
    await user.click(await screen.findByRole("button", { name: "alpha.rs" }));
    await screen.findByRole("tab", { name: "alpha.rs" });
    const content = container.querySelector(".cm-content") as HTMLElement;
    await user.click(content);

    const name = "Workspace listing";
    await user.selectOptions(screen.getByLabelText("Snippets"), name);
    const snippet = snippetByName(name);
    expect(snippet).toBeDefined();
    await waitFor(() =>
      expect(container.querySelector(".cm-content")?.textContent).toContain(
        'list("data/raw")',
      ),
    );
    // The menu resets so the same snippet can be inserted again.
    expect((screen.getByLabelText("Snippets") as HTMLSelectElement).value).toBe("");
  });

  it("turns a Cargo-only snippet picked on a single file into a new Cargo bin", async () => {
    const user = userEvent.setup();
    const api = useWorkbenchStore.getState().api as unknown as ReturnType<typeof fakeApi>;
    const { container } = render(<ScriptEditor />);
    await user.click(await screen.findByRole("button", { name: "alpha.rs" }));
    await screen.findByRole("tab", { name: "alpha.rs" });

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
    expect(await screen.findByRole("tab", { name: "dem_stats.rs" })).toBeTruthy();
    await waitFor(() =>
      expect(container.querySelector(".cm-content")?.textContent).toContain("tiff::decoder"),
    );
    expect(screen.getByText(/created scripts\/src\/bin\/dem_stats\.rs/)).toBeTruthy();
  });

  it("inserts a Cargo-only snippet into a Cargo bin tab", async () => {
    const user = userEvent.setup();
    const { container } = render(<ScriptEditor />);
    await user.click(await screen.findByRole("button", { name: "analyse.rs" }));
    await screen.findByRole("tab", { name: "analyse.rs" });
    const content = container.querySelector(".cm-content") as HTMLElement;
    await user.click(content);

    // analyse.rs is scripts/src/bin/analyse.rs — compiled with the seeded
    // Cargo project, so the tiff crate resolves.
    await user.selectOptions(screen.getByLabelText("Snippets"), "DEM stats");
    await waitFor(() =>
      expect(container.querySelector(".cm-content")?.textContent).toContain("tiff::decoder"),
    );
  });

  it("runs the active script with Ctrl+Enter, like the Run button", async () => {
    const user = userEvent.setup();
    const runScriptMock = vi.mocked(runScript);
    runScriptMock.mockClear();
    const { container } = render(<ScriptEditor />);
    await user.click(await screen.findByRole("button", { name: "alpha.rs" }));
    await screen.findByRole("tab", { name: "alpha.rs" });
    // The status bar advertises the shortcut.
    expect(screen.getByText("Ctrl+Enter to run")).toBeTruthy();

    const content = container.querySelector(".cm-content") as HTMLElement;
    await user.click(content);
    // CodeMirror's keymap listens for keydown on its content DOM; jsdom focus
    // after a synthetic click is unreliable, so dispatch the chord directly.
    fireEvent.keyDown(content, { key: "Enter", code: "Enter", ctrlKey: true, keyCode: 13 });

    await waitFor(() => expect(runScriptMock).toHaveBeenCalledTimes(1));
    expect(runScriptMock.mock.calls[0][0]).toBe("scripts/alpha.rs");
    expect(typeof runScriptMock.mock.calls[0][1]).toBe("function");
  });
});
