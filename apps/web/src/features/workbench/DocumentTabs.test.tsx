import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { useScriptStore } from "./scriptStore";
import { useWorkspaceLayout } from "./workspaceLayout";
import DocumentTabs from "./DocumentTabs";

const layout = useWorkspaceLayout.getState();

beforeEach(() => {
  useWorkspaceLayout.setState(layout, true);
  useScriptStore.setState({ tabs: [], activePath: null, scripts: [] }, false);
});

describe("the editor group's tabs", () => {
  it("always offers the canvas, and it is the one showing first", () => {
    render(<DocumentTabs />);
    const canvas = screen.getByRole("tab", { name: "Canvas" });
    expect(canvas.getAttribute("aria-selected")).toBe("true");
  });

  it("lists an open script beside the canvas and switches to it", () => {
    useScriptStore.setState({
      tabs: [{ path: "scripts/ndvi.rs", text: "fn main() {}", savedText: "fn main() {}" }],
      activePath: "scripts/ndvi.rs",
    });
    render(<DocumentTabs />);
    const tab = screen.getByRole("tab", { name: /ndvi\.rs/ });
    fireEvent.click(tab);
    expect(useWorkspaceLayout.getState().screen).toBe("editor");
  });

  it("marks the active script and leaves the canvas unselected", () => {
    useWorkspaceLayout.getState().setScreen("editor");
    useScriptStore.setState({
      tabs: [{ path: "scripts/ndvi.rs", text: "edited", savedText: "fn main() {}" }],
      activePath: "scripts/ndvi.rs",
    });
    render(<DocumentTabs />);
    expect(screen.getByRole("tab", { name: /ndvi\.rs/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "Canvas" }).getAttribute("aria-selected")).toBe("false");
  });

  it("drops a dirty dot on a tab whose buffer has unsaved text", () => {
    useScriptStore.setState({
      tabs: [{ path: "scripts/ndvi.rs", text: "edited", savedText: "fn main() {}" }],
      activePath: "scripts/ndvi.rs",
    });
    render(<DocumentTabs />);
    expect(screen.getByTitle("Unsaved changes")).toBeTruthy();
  });

  it("closes a tab from its own control, not from a click on the tab", () => {
    useScriptStore.setState({
      tabs: [
        { path: "scripts/a.rs", text: "a", savedText: "a" },
        { path: "scripts/b.rs", text: "b", savedText: "b" },
      ],
      activePath: "scripts/a.rs",
    });
    render(<DocumentTabs />);
    fireEvent.click(screen.getByRole("button", { name: "Close a.rs" }));
    expect(useScriptStore.getState().tabs.map((tab) => tab.path)).toEqual(["scripts/b.rs"]);
    // Closing is not switching: the group stays on the screen it was showing.
    expect(screen.getByRole("tab", { name: /b\.rs/ })).toBeTruthy();
  });

  it("returns to the canvas when the canvas tab is clicked from the editor", () => {
    useWorkspaceLayout.getState().setScreen("editor");
    render(<DocumentTabs />);
    fireEvent.click(screen.getByRole("tab", { name: "Canvas" }));
    expect(useWorkspaceLayout.getState().screen).toBe("canvas");
  });
});

describe("the tab row's keyboard and its discard question", () => {
  it("names the pane each tab controls", () => {
    useScriptStore.setState({
      tabs: [{ path: "scripts/ndvi.rs", text: "x", savedText: "x" }],
      activePath: "scripts/ndvi.rs",
    });
    render(<DocumentTabs />);

    expect(screen.getByRole("tab", { name: "Canvas" }).getAttribute("aria-controls")).toBe(
      "document-pane-canvas",
    );
    expect(screen.getByRole("tab", { name: /ndvi\.rs/ }).getAttribute("aria-controls")).toBe(
      "document-pane-editor",
    );
  });

  it("keeps one tab in the tab order and walks the row with the arrows", () => {
    useScriptStore.setState({
      tabs: [
        { path: "scripts/a.rs", text: "a", savedText: "a" },
        { path: "scripts/b.rs", text: "b", savedText: "b" },
      ],
      activePath: "scripts/a.rs",
    });
    useWorkspaceLayout.getState().setScreen("editor");
    render(<DocumentTabs />);

    expect(screen.getByRole("tab", { name: /a\.rs/ }).getAttribute("tabindex")).toBe("0");
    expect(screen.getByRole("tab", { name: /b\.rs/ }).getAttribute("tabindex")).toBe("-1");
    expect(screen.getByRole("tab", { name: "Canvas" }).getAttribute("tabindex")).toBe("-1");

    fireEvent.keyDown(screen.getByRole("tab", { name: /a\.rs/ }), { key: "ArrowRight" });

    // The arrow selects as it goes, the way an editor's tabs do.
    expect(useScriptStore.getState().activePath).toBe("scripts/b.rs");
    expect(useWorkspaceLayout.getState().screen).toBe("editor");

    fireEvent.keyDown(screen.getByRole("tab", { name: /b\.rs/ }), { key: "ArrowRight" });
    expect(useWorkspaceLayout.getState().screen).toBe("canvas");
  });

  it("keeps a dirty tab when the discard is declined", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    useScriptStore.setState({
      tabs: [{ path: "scripts/ndvi.rs", text: "edited", savedText: "fn main() {}" }],
      activePath: "scripts/ndvi.rs",
    });
    render(<DocumentTabs />);

    fireEvent.click(screen.getByRole("button", { name: "Close ndvi.rs" }));

    expect(confirm).toHaveBeenCalledWith("Discard unsaved changes to ndvi.rs?");
    expect(useScriptStore.getState().tabs).toHaveLength(1);
    confirm.mockRestore();
  });

  it("closes a dirty tab when the discard is accepted", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    useScriptStore.setState({
      tabs: [{ path: "scripts/ndvi.rs", text: "edited", savedText: "fn main() {}" }],
      activePath: "scripts/ndvi.rs",
    });
    render(<DocumentTabs />);

    fireEvent.click(screen.getByRole("button", { name: "Close ndvi.rs" }));

    expect(useScriptStore.getState().tabs).toHaveLength(0);
    confirm.mockRestore();
  });

  it("does not ask about a tab with nothing unsaved", () => {
    const confirm = vi.spyOn(window, "confirm");
    useScriptStore.setState({
      tabs: [{ path: "scripts/ndvi.rs", text: "x", savedText: "x" }],
      activePath: "scripts/ndvi.rs",
    });
    render(<DocumentTabs />);

    fireEvent.click(screen.getByRole("button", { name: "Close ndvi.rs" }));

    expect(confirm).not.toHaveBeenCalled();
    confirm.mockRestore();
  });
});
