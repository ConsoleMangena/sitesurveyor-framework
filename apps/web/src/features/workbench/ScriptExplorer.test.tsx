/**
 * The explorer column: the two groups of scripts, the rows that open one, the
 * delete, and the flow that creates a new script.
 *
 * It reads and calls `scriptStore` — the documents are covered by
 * scriptStore.test.ts — so these tests assert what an operator sees and which
 * store call a click makes.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { EngineApi } from "./engineApi";
import ScriptExplorer from "./ScriptExplorer";
import { useScriptStore } from "./scriptStore";
import { useWorkbenchStore } from "./workbench-store";
import { useWorkspaceLayout } from "./workspaceLayout";

function fakeApi(seed: Record<string, string> = {}) {
  // A tiny in-memory workspace, so what a test deletes or creates shows up in
  // the next listing the explorer asks for.
  const files = new Map<string, string>(
    Object.entries({
      "scripts/alpha.rs": "fn main() {}\n",
      "scripts/src/bin/analyse.rs": "fn main() {}\n",
      ...seed,
    }),
  );
  const folderOf = (path: string) => path.split("/").slice(0, -1).join("/");
  return {
    listWorkspaceDir: vi.fn(async (dir: string) => ({
      path: dir,
      parent: null,
      parts: [],
      entries: [...files.keys()]
        .filter((path) => folderOf(path) === dir)
        .map((path) => ({
          name: path.split("/").pop(),
          path,
          type: "file" as const,
          kind: "other" as const,
          size_bytes: 12,
          mtime: 0,
        })),
    })),
    readWorkspaceText: vi.fn(async (path: string) => {
      if (!files.has(path)) throw new Error(`HTTP 404: ${path} is gone`);
      return { path, text: files.get(path) ?? "", size_bytes: 13, mtime: 0 };
    }),
    saveWorkspaceText: vi.fn(async (path: string, text: string) => {
      files.set(path, text);
      return {};
    }),
    createWorkspaceText: vi.fn(async (path: string, text: string) => {
      if (files.has(path)) throw new Error(`HTTP 409: ${path} already exists`);
      files.set(path, text);
      return {};
    }),
    deleteWorkspaceEntry: vi.fn(async (path: string) => {
      files.delete(path);
      return {};
    }),
  };
}

type FakeApi = ReturnType<typeof fakeApi>;

const apiOf = () => useWorkbenchStore.getState().api as unknown as FakeApi;

const NAME_HINT = "A script name is one word: letters, digits, - and _";

describe("ScriptExplorer", () => {
  let confirm: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    localStorage.clear();
    confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    useWorkbenchStore.setState({
      connection: "ready",
      api: fakeApi() as unknown as EngineApi,
      log: [],
      logSources: [],
    });
    // A listed, closed workspace: the rows come from the store, not from the
    // mount refresh.
    useScriptStore.setState({
      scripts: ["scripts/alpha.rs", "scripts/src/bin/analyse.rs"],
      tabs: [],
      activePath: null,
      draft: null,
    });
    useWorkspaceLayout.setState({ screen: "canvas" });
  });

  afterEach(() => {
    confirm.mockRestore();
  });

  it("lists single-file scripts and Cargo bins in their own groups", () => {
    render(<ScriptExplorer />);

    const explorer = screen.getByLabelText("Script explorer");
    // The view fills the sidebar and leaves the title row and the edge to it;
    // what it keeps of its own header is the action that acts on the listing.
    expect(screen.getByText("Scripts")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refresh the script list" })).toBeTruthy();
    expect(explorer.className).not.toContain("border-r");
    expect(explorer.className).toContain("flex-1");
    expect(screen.getByText("scripts/")).toBeTruthy();
    expect(screen.getByText("src/bin — Cargo")).toBeTruthy();
    expect(screen.getByRole("button", { name: "alpha.rs" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "analyse.rs" })).toBeTruthy();
    expect(screen.getByText(/Single files run on bare rustc/)).toBeTruthy();
  });

  it("lists what the engine holds when nothing has been listed yet", async () => {
    useScriptStore.setState({ scripts: [] });
    render(<ScriptExplorer />);

    expect(await screen.findByRole("button", { name: "alpha.rs" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "analyse.rs" })).toBeTruthy();
  });

  it("opens a script when its row is clicked", async () => {
    const user = userEvent.setup();
    render(<ScriptExplorer />);

    await user.click(screen.getByRole("button", { name: "alpha.rs" }));

    await waitFor(() =>
      expect(useScriptStore.getState().tabs.map((tab) => tab.path)).toEqual([
        "scripts/alpha.rs",
      ]),
    );
    expect(useScriptStore.getState().activePath).toBe("scripts/alpha.rs");
    expect(
      screen.getByRole("button", { name: "alpha.rs" }).getAttribute("aria-current"),
    ).toBe("true");
    // The editor group shows what was opened, even from the map.
    expect(useWorkspaceLayout.getState().screen).toBe("editor");
  });

  it("marks an open script with unsaved edits", () => {
    useScriptStore.setState({
      tabs: [{ path: "scripts/alpha.rs", text: "edited", savedText: "fn main() {}\n" }],
      activePath: "scripts/alpha.rs",
    });
    render(<ScriptExplorer />);

    expect(screen.getByTitle("Unsaved changes")).toBeTruthy();
  });

  it("deletes a script once the operator confirms it", async () => {
    const user = userEvent.setup();
    render(<ScriptExplorer />);

    await user.click(screen.getByRole("button", { name: "Delete alpha.rs" }));

    expect(confirm).toHaveBeenCalled();
    await waitFor(() =>
      expect(apiOf().deleteWorkspaceEntry).toHaveBeenCalledWith("scripts/alpha.rs"),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "alpha.rs" })).toBeNull(),
    );
    expect(screen.getByRole("status").textContent).toBe("deleted scripts/alpha.rs");
  });

  it("keeps the script when the delete is declined", async () => {
    const user = userEvent.setup();
    confirm.mockReturnValue(false);
    render(<ScriptExplorer />);

    await user.click(screen.getByRole("button", { name: "Delete alpha.rs" }));

    expect(apiOf().deleteWorkspaceEntry).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "alpha.rs" })).toBeTruthy();
  });

  it("reports the engine's reason when the delete fails", async () => {
    const user = userEvent.setup();
    apiOf().deleteWorkspaceEntry.mockRejectedValueOnce(new Error("HTTP 403: read-only"));
    render(<ScriptExplorer />);

    await user.click(screen.getByRole("button", { name: "Delete alpha.rs" }));

    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("HTTP 403: read-only"),
    );
    expect(screen.getByRole("status").className).toContain("text-destructive");
  });

  it("creates a Cargo bin from the name row and opens it", async () => {
    const user = userEvent.setup();
    render(<ScriptExplorer />);

    await user.click(screen.getByRole("button", { name: "New Cargo bin script" }));
    await user.type(screen.getByLabelText("New script name"), "dem_stats{Enter}");

    await waitFor(() =>
      expect(apiOf().createWorkspaceText).toHaveBeenCalledWith(
        "scripts/src/bin/dem_stats.rs",
        expect.stringContaining("serde_json::json!"),
      ),
    );
    await waitFor(() => expect(useScriptStore.getState().draft).toBeNull());
    expect(useScriptStore.getState().activePath).toBe("scripts/src/bin/dem_stats.rs");
    expect(screen.getByRole("button", { name: "dem_stats.rs" })).toBeTruthy();
  });

  it("refuses a name that is not one word, and writes nothing", async () => {
    const user = userEvent.setup();
    render(<ScriptExplorer />);

    await user.click(screen.getByRole("button", { name: "New script" }));
    await user.type(screen.getByLabelText("New script name"), "a/b{Enter}");

    expect(screen.getByRole("status").textContent).toBe(NAME_HINT);
    expect(apiOf().createWorkspaceText).not.toHaveBeenCalled();
  });

  it("reopens a half-typed name as the draft it was left in", () => {
    useScriptStore.setState({ draft: { kind: "cargo", name: "half-typed" } });
    render(<ScriptExplorer />);

    const input = screen.getByLabelText("New script name") as HTMLInputElement;
    expect(input.value).toBe("half-typed");
  });

  it("closes the name row on Escape without creating anything", async () => {
    const user = userEvent.setup();
    render(<ScriptExplorer />);

    await user.click(screen.getByRole("button", { name: "New script" }));
    await user.type(screen.getByLabelText("New script name"), "half-typed{Escape}");

    expect(screen.queryByLabelText("New script name")).toBeNull();
    expect(useScriptStore.getState().draft).toBeNull();
    expect(apiOf().createWorkspaceText).not.toHaveBeenCalled();
  });

  it("re-lists the folders from the header button", async () => {
    const user = userEvent.setup();
    useWorkbenchStore.setState({
      api: fakeApi({ "scripts/gamma.rs": "fn main() {}\n" }) as unknown as EngineApi,
    });
    render(<ScriptExplorer />);

    await user.click(screen.getByRole("button", { name: "Refresh the script list" }));

    expect(await screen.findByRole("button", { name: "gamma.rs" })).toBeTruthy();
  });
});
