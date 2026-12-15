import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

// The views themselves are somebody else's components with their own tests; the
// sidebar's job is to put the right one on screen under the right title.
vi.mock("./ScriptExplorer", () => ({ default: () => <div>the script list</div> }));
vi.mock("./LayerTree", () => ({
  default: ({ children }: { children?: React.ReactNode }) => <div>the layer tree{children}</div>,
}));
vi.mock("./FilesSection", () => ({ default: () => <div>the files</div> }));
vi.mock("./RunPanel", () => ({ default: () => <div>the run form</div> }));
vi.mock("./EngineSettingsSection", () => ({ default: () => <div>the engine settings</div> }));

import SidebarPanel from "./SidebarPanel";
import { useWorkspaceLayout } from "./workspaceLayout";

const initial = useWorkspaceLayout.getState();

beforeEach(() => {
  localStorage.clear();
  useWorkspaceLayout.setState(initial, true);
});

describe("the sidebar", () => {
  it("opens on the script list, under a title that names it", () => {
    render(<SidebarPanel />);
    expect(screen.getByRole("heading", { name: "Scripts" })).toBeTruthy();
    expect(screen.getByText("the script list")).toBeTruthy();
  });

  it("shows the view the activity bar selected, and only that one", () => {
    useWorkspaceLayout.getState().showView("layers");
    render(<SidebarPanel />);
    expect(screen.getByRole("heading", { name: "Layers" })).toBeTruthy();
    expect(screen.getByText("the layer tree")).toBeTruthy();
    expect(screen.getByText("the files")).toBeTruthy();
    expect(screen.queryByText("the script list")).toBeNull();
  });

  it("names the run form", () => {
    useWorkspaceLayout.getState().showView("run");
    render(<SidebarPanel />);
    expect(screen.getByRole("heading", { name: "Run" })).toBeTruthy();
    expect(screen.getByText("the run form")).toBeTruthy();
  });

  it("names the engine view", () => {
    useWorkspaceLayout.getState().showView("settings");
    render(<SidebarPanel />);
    expect(screen.getByRole("heading", { name: "Engine" })).toBeTruthy();
    expect(screen.getByText("the engine settings")).toBeTruthy();
  });

  it("folds itself from its own control", () => {
    useWorkspaceLayout.getState().setSidebarOpen(true);
    render(<SidebarPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Hide the sidebar" }));
    expect(useWorkspaceLayout.getState().sidebarOpen).toBe(false);
  });
});
