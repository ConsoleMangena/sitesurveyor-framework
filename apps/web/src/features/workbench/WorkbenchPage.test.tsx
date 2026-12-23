import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";

// The page is a composition, and this is the test that it composes: the heavy
// children are replaced so the five regions can be counted, and the stores are
// the real ones.
vi.mock("./WorkbenchMap", () => ({ default: () => <div>the map</div> }));
vi.mock("./ScriptEditor", () => ({ default: () => <div>the editor</div> }));
vi.mock("./FileManager", () => ({ default: () => <div>the file manager</div> }));
vi.mock("./RunPanel", () => ({ default: () => <div>the run form</div> }));
vi.mock("./LayerTree", () => ({
  default: ({ children }: { children?: React.ReactNode }) => <div>the layer tree{children}</div>,
}));
vi.mock("./FilesSection", () => ({ default: () => <div>the files</div> }));
vi.mock("./EngineSettingsSection", () => ({ default: () => <div>the engine settings</div> }));
vi.mock("./ScriptExplorer", () => ({ default: () => <div>the script list</div> }));
vi.mock("./WorkbenchPanel", () => ({
  default: () => (
    <div role="tablist" aria-label="Panel">
      <button type="button" role="tab" aria-selected="true">
        Output
      </button>
    </div>
  ),
}));
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => vi.fn(),
}));
vi.mock("@/lib/desktop/tauri", () => ({ isTauri: () => false, loadWindow: vi.fn() }));
vi.mock("@/lib/repositories/projects", () => ({ getProject: vi.fn(async () => null) }));
vi.mock("./engineApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./engineApi")>()),
  desktopEngineStats: vi.fn(async () => null),
}));

import WorkbenchPage from "./WorkbenchPage";
import { useScriptStore } from "./scriptStore";
import { useWorkbenchStore } from "./workbench-store";
import { useWorkspaceLayout } from "./workspaceLayout";

const layout = useWorkspaceLayout.getState();

function readyEngine() {
  useWorkbenchStore.setState({
    connection: "ready",
    api: { baseUrl: "http://127.0.0.1:8731", listWorkspaceDir: vi.fn(async () => ({ entries: [] })) } as never,
    health: null,
    appendLog: vi.fn(),
    refresh: vi.fn(async () => {}),
    loadJobs: vi.fn(async () => {}),
    connect: vi.fn(async () => {}),
    exportSession: vi.fn(() => ({})),
    importSession: vi.fn(async () => {}),
    resetSandbox: vi.fn(async () => {}),
  } as never);
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  useWorkspaceLayout.setState(layout, true);
  useScriptStore.setState({ scripts: [], tabs: [], activePath: null, draft: null });
  useWorkbenchStore.setState({ connection: "connecting", api: null, health: null, job: null });
});

describe("the sandbox window", () => {
  it("is an activity bar, an editor group and a status bar once the engine is up", () => {
    readyEngine();
    render(<WorkbenchPage />);

    // The activity bar: one control per view, and the views are named.
    expect(screen.getByRole("button", { name: "Scripts" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Layers" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Run" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Prepare" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Engine" })).toBeTruthy();

    // The editor group: a tab row holding the pinned canvas, the canvas itself,
    // and the panel docked under it.
    expect(screen.getByRole("tablist", { name: "Open editors" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Canvas" })).toBeTruthy();
    expect(screen.getByRole("tabpanel", { name: "Canvas" })).toBeTruthy();
    expect(screen.getByRole("tablist", { name: "Panel" })).toBeTruthy();

    // The status bar, across the foot.
    expect(screen.getByRole("contentinfo", { name: "Sandbox status bar" })).toBeTruthy();

    // Folded by default: the activity bar says what can be opened, and none of
    // it is paying for width yet.
    expect(useWorkspaceLayout.getState().sidebarOpen).toBe(false);
    expect(screen.queryByRole("heading", { name: "Scripts" })).toBeNull();
  });

  it("marks itself with the engine's own logo, not a satellite", () => {
    readyEngine();
    render(<WorkbenchPage />);

    // The engine this window drives is the Earth Observation engine, and the
    // mark is its own logo, served from public/ — the shared component the
    // editor's status bar uses rather than a second copy.
    const heading = screen.getByRole("heading", { name: "Sandbox" });
    const mark = heading.parentElement?.querySelector(
      'img[alt="The Sandbox engine is Rust"]',
    );
    expect(mark).toBeTruthy();
    // This copy names the window, so it keeps its accessible name.
    expect(mark).toHaveAttribute("src", "/rustengine-icon.png");
    // It sits before the title, where a window mark belongs.
    expect(heading.previousElementSibling).toBe(mark);
  });

  it("gives the sidebar to the view whose icon was clicked", async () => {
    readyEngine();
    render(<WorkbenchPage />);

    act(() => useWorkspaceLayout.getState().showView("run"));

    expect(screen.getByRole("heading", { name: "Run" })).toBeTruthy();
    expect(screen.getByText("the run form")).toBeTruthy();
  });

  it("restores the script session once, not once per reconnect", () => {
    const restoreSession = vi.fn(async () => {});
    useScriptStore.setState({ restoreSession });
    readyEngine();
    render(<WorkbenchPage />);

    expect(restoreSession).toHaveBeenCalledTimes(1);

    // The engine drops and comes back: the tabs opened since the restore are
    // the operator's now, and must not be replaced by the stored ones.
    act(() => useWorkbenchStore.setState({ connection: "offline" }));
    act(() => useWorkbenchStore.setState({ connection: "ready" }));

    expect(restoreSession).toHaveBeenCalledTimes(1);
  });
});
