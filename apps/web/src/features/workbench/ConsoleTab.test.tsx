/**
 * Console tab tests: the run button posts the editor's code through the
 * store's job flow, every run keeps its own block in the output pane, a
 * selection runs on its own, and scripts are files in the workspace.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import ConsoleTab from "./ConsoleTab";
import { backspaceIndent, completePythonToken, highlightPython, indentForNextLine } from "./pythonHighlight";
import { useWorkbenchStore } from "./workbench-store";
import type { EngineApi } from "./engineApi";
import type { FileArtifact, JobInfo } from "./types";

function mockApi(exec = vi.fn(), overrides: Record<string, unknown> = {}) {
  return {
    exec,
    subscribeJob: vi.fn(),
    files: vi.fn().mockResolvedValue([]),
    scripts: vi.fn().mockResolvedValue([]),
    saveScript: vi.fn().mockResolvedValue(undefined),
    readScript: vi.fn().mockResolvedValue(""),
    deleteScript: vi.fn().mockResolvedValue(undefined),
    fileUrl: (name: string) => `http://engine/files/${name}`,
    ...overrides,
  } as unknown as EngineApi;
}

function jobFixture(overrides: Partial<JobInfo> = {}): JobInfo {
  return {
    id: "job1",
    kind: "exec",
    title: "Console",
    status: "queued",
    error: null,
    started: null,
    finished: null,
    events: 0,
    dropped: 0,
    ...overrides,
  };
}

function imageFixture(name: string): FileArtifact {
  return { name, kind: "image", size_bytes: 1024, mtime: 0 };
}

/** The editor opens empty, so a test that runs supplies its own code. */
function typeCode(code = "print('from the test')") {
  const editor = screen.getByRole("textbox", {
    name: "Python code to run in the engine",
  }) as HTMLTextAreaElement;
  fireEvent.change(editor, { target: { value: code } });
  return editor;
}

describe("ConsoleTab", () => {
  beforeEach(() => {
    useWorkbenchStore.setState({
      connection: "ready",
      api: mockApi(),
      job: null,
      log: [],
    });
  });

  it("renders the editor with the engine-environment hint", () => {
    render(<ConsoleTab />);
    const editor = screen.getByRole("textbox", {
      name: "Python code to run in the engine",
    }) as HTMLTextAreaElement;
    // No starter code: the editor opens empty, the contract lives in the header hint.
    expect(editor.value).toBe("");
    expect(screen.getAllByText(/import src\.config as cfg/).length).toBeGreaterThanOrEqual(1);
  });

  it("marks the AOI the run will process and sends it with the code", async () => {
    const exec = vi.fn().mockResolvedValue(jobFixture());
    useWorkbenchStore.setState({
      api: mockApi(exec),
      health: {
        status: "ok",
        runtime: "sitesurveyor-engine 0.1.0",
        aoi: {
          lat: -19.5,
          lon: 29.85,
          half_deg: 0.12,
          bbox_wgs84: [29.75, -19.6, 29.95, -19.4],
          slug: "19.50S_29.85E",
          utm_zone: 35,
          epsg: 32735,
          cell_m: 30,
          polygon: [[29.75, -19.6], [29.95, -19.6], [29.95, -19.4], [29.75, -19.4], [29.75, -19.6]],
          drawn: true,
          vertices: 4,
          area_km2: 464.1,
        },
        client: "Acme",
        has_api_key: false,
        dirs: { raw: "raw", external: "external", out: "outputs" },
      },
    });

    render(<ConsoleTab />);
    // The AOI is written out, not hidden in a tooltip: what `aoi` is, how big,
    // and where -- plus the names in scope.
    expect(screen.getByText(/ring · 4 corners/)).toBeTruthy();
    expect(screen.getByText(/km²/)).toBeTruthy();
    expect(screen.getByText(/centre -19\.50000, 29\.85000/)).toBeTruthy();
    expect(screen.getByText("in scope: aoi · geometry · site")).toBeTruthy();
    // Its ring is the engine's, so there is nothing left to apply.
    expect(screen.queryByRole("button", { name: /map ring not applied/ })).toBeNull();

    typeCode("print(aoi.bounds)");
    fireEvent.click(screen.getByRole("button", { name: /Run/ }));

    await vi.waitFor(() => expect(exec).toHaveBeenCalledTimes(1));
    expect(exec.mock.calls[0][3]).toEqual({
      lat: -19.5,
      lon: 29.85,
      half_deg: 0.12,
      client: "Acme",
      polygon: [[29.75, -19.6], [29.95, -19.6], [29.95, -19.4], [29.75, -19.4], [29.75, -19.6]],
    });
  });

  it("sends no site when the engine has not reported one", async () => {
    const exec = vi.fn().mockResolvedValue(jobFixture());
    useWorkbenchStore.setState({ api: mockApi(exec), health: null });

    render(<ConsoleTab />);
    typeCode("print('plain')");
    fireEvent.click(screen.getByRole("button", { name: /Run/ }));

    await vi.waitFor(() => expect(exec).toHaveBeenCalledTimes(1));
    expect(exec.mock.calls[0][3]).toBeNull();
    // The strip still says a name is in scope, with no numbers to quote yet.
    expect(screen.getByText("engine default area")).toBeTruthy();
  });

  it("flags a drawn ring the engine has not applied, and applies it on click", async () => {
    const applyTarget = vi.fn().mockResolvedValue(undefined);
    const ring: Array<[number, number]> = [[29.75, -19.6], [29.95, -19.6], [29.95, -19.4], [29.75, -19.4]];
    useWorkbenchStore.setState({ api: mockApi(), applyTarget, aoiPolygon: ring, health: null });

    render(<ConsoleTab />);
    expect(screen.getByText("engine default area")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /map ring not applied/ }));

    await vi.waitFor(() => expect(applyTarget).toHaveBeenCalledTimes(1));
    expect(applyTarget.mock.calls[0][0]).toMatchObject({ lat: -19.5, lon: 29.85, polygon: ring });
  });

  it("inserts aoi into the editor when the AOI strip is clicked", () => {
    render(<ConsoleTab />);
    const editor = screen.getByRole("textbox", {
      name: "Python code to run in the engine",
    }) as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: "print()" } });
    editor.setSelectionRange(6, 6);

    fireEvent.click(screen.getByRole("button", { name: /aoi/ }));

    expect(editor.value).toBe("print(aoi)");
  });

  it("runs the code through the job flow when Run is clicked", async () => {
    const exec = vi.fn().mockResolvedValue(jobFixture());
    useWorkbenchStore.setState({ api: mockApi(exec) });

    render(<ConsoleTab />);
    const editor = screen.getByRole("textbox", {
      name: "Python code to run in the engine",
    }) as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: "print('from the test')" } });
    fireEvent.click(screen.getByRole("button", { name: /Run/ }));

    await vi.waitFor(() => {
      expect(exec).toHaveBeenCalledTimes(1);
      expect(exec.mock.calls[0][0]).toContain("from the test");
    });
  });

  it("shows the run's own lines in the output pane", async () => {
    const exec = vi.fn().mockResolvedValue(jobFixture());
    useWorkbenchStore.setState({ api: mockApi(exec), log: ["an older line"] });

    render(<ConsoleTab />);
    typeCode();
    fireEvent.click(screen.getByRole("button", { name: /Run/ }));

    // The engine streams into the shared log after the run starts.
    await vi.waitFor(() => expect(exec).toHaveBeenCalled());
    useWorkbenchStore.setState({
      job: jobFixture({ status: "done", started: 1, finished: 1.4 }),
      log: ["an older line", "console says: hello", "Traceback (most recent call last):"],
    });

    await vi.waitFor(() => {
      expect(screen.getByText("console says: hello")).toBeTruthy();
      expect(screen.getByText("Traceback (most recent call last):")).toBeTruthy();
    });
    // Lines from before this run stay out of the pane.
    expect(screen.queryByText("an older line")).toBeNull();
  });

  it("keeps earlier log lines when a job starts, so the console's output slice still finds the run", async () => {
    const exec = vi.fn().mockResolvedValue(jobFixture());
    useWorkbenchStore.setState({ api: mockApi(exec), log: ["an older line"], job: null });

    render(<ConsoleTab />);
    typeCode();
    fireEvent.click(screen.getByRole("button", { name: /Run/ }));

    await vi.waitFor(() => expect(exec).toHaveBeenCalled());
    // startJob must append the banner, not replace the log: the console took
    // its slice start from the log length before the run.
    const log = useWorkbenchStore.getState().log;
    expect(log[0]).toBe("an older line");
    expect(log.at(-1)).toContain("Console — job job1");
  });

  it("keeps a block per run instead of wiping the previous output", async () => {
    const exec = vi.fn().mockResolvedValue(jobFixture());
    useWorkbenchStore.setState({ api: mockApi(exec), job: null, log: [] });
    render(<ConsoleTab />);
    typeCode();

    fireEvent.click(screen.getByRole("button", { name: /Run/ }));
    await vi.waitFor(() => expect(exec).toHaveBeenCalledTimes(1));
    useWorkbenchStore.setState({
      job: jobFixture({ status: "done", started: 1, finished: 1.2 }),
      log: [...useWorkbenchStore.getState().log, "first run says hi"],
    });
    await vi.waitFor(() => expect(screen.getByText("first run says hi")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: /Run/ }));
    await vi.waitFor(() => expect(exec).toHaveBeenCalledTimes(2));
    useWorkbenchStore.setState({
      job: jobFixture({ id: "job2", status: "done", started: 2, finished: 2.6 }),
      log: [...useWorkbenchStore.getState().log, "second run says hi"],
    });

    await vi.waitFor(() => expect(screen.getByText("second run says hi")).toBeTruthy());
    expect(screen.getByText("first run says hi")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /Collapse Console run/ })).toHaveLength(2);
    expect(screen.getByText("2 runs")).toBeTruthy();
  });

  it("runs only the selected lines when the editor has a selection", async () => {
    const exec = vi.fn().mockResolvedValue(jobFixture());
    useWorkbenchStore.setState({ api: mockApi(exec) });
    render(<ConsoleTab />);

    const editor = screen.getByRole("textbox", {
      name: "Python code to run in the engine",
    }) as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: "print('one')\nprint('two')" } });
    editor.setSelectionRange(0, 12);
    fireEvent.click(screen.getByRole("button", { name: /Run/ }));

    await vi.waitFor(() => expect(exec).toHaveBeenCalled());
    expect(exec.mock.calls[0][0]).toBe("print('one')");
    expect(screen.getByText(/selection · 1 line/)).toBeTruthy();
  });

  it("shows a thumbnail for an image the run wrote", async () => {
    const exec = vi.fn().mockResolvedValue(jobFixture());
    const files = vi.fn().mockResolvedValue([imageFixture("ndvi.png")]);
    useWorkbenchStore.setState({ api: mockApi(exec, { files }), job: null, log: [] });

    render(<ConsoleTab />);
    typeCode();
    fireEvent.click(screen.getByRole("button", { name: /Run/ }));
    await vi.waitFor(() => expect(exec).toHaveBeenCalled());
    useWorkbenchStore.setState({
      job: jobFixture({ status: "done", started: 1, finished: 1.1 }),
      log: [...useWorkbenchStore.getState().log, "wrote outputs/ndvi.png"],
    });

    const thumb = await screen.findByRole("img", { name: "ndvi.png" });
    expect(thumb.getAttribute("src")).toBe("http://engine/files/ndvi.png");
    // Clicking opens the full picture, not a new tab.
    fireEvent.click(thumb);
    expect(screen.getByLabelText("Close preview")).toBeTruthy();
  });

  it("disables Run while a job is running", () => {
    useWorkbenchStore.setState({
      job: jobFixture({ id: "running1", status: "running", started: Date.now() / 1000 }),
    });
    render(<ConsoleTab />);
    expect(screen.getByRole("button", { name: /Run/ })).toBeDisabled();
    expect(screen.getByText(/^running ·/)).toBeTruthy();
  });

  it("shows the finished status with elapsed time", () => {
    useWorkbenchStore.setState({
      job: jobFixture({ id: "done1", status: "done", started: 1, finished: 2.5 }),
    });
    render(<ConsoleTab />);
    expect(screen.getByText(/done · 1\.5 s/)).toBeTruthy();
  });

  it("keeps the header to run controls, with text and script actions in menus", () => {
    render(<ConsoleTab />);
    expect(screen.getByRole("button", { name: /Focus/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Persistent kernel/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Scripts/ })).toBeTruthy();
    // The loose "save as…" field and the font buttons only appear when asked for.
    expect(screen.queryByLabelText("Script name to save")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Aa" }));
    expect(screen.getByRole("menuitem", { name: "Increase font size" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Decrease font size" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Toggle soft wrap" })).toBeTruthy();
  });

  it("saves a script as a .py file in the workspace", async () => {
    const saveScript = vi.fn().mockResolvedValue(undefined);
    useWorkbenchStore.setState({ api: mockApi(vi.fn(), { saveScript }), job: null, log: [] });
    render(<ConsoleTab />);

    typeCode("import src.config as cfg\nprint(cfg.OUT)");

    fireEvent.click(screen.getByRole("button", { name: /Scripts/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Save as/ }));
    const input = screen.getByLabelText("Script name to save");
    fireEvent.change(input, { target: { value: "my_check" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await vi.waitFor(() => expect(saveScript).toHaveBeenCalled());
    expect(saveScript.mock.calls[0][0]).toBe("my_check.py");
    expect(String(saveScript.mock.calls[0][1])).toContain("import src.config as cfg");
  });

  it("falls back to the browser when the engine has no scripts folder", async () => {
    const saveScript = vi.fn().mockRejectedValue(new Error("/scripts/x.py → HTTP 404"));
    useWorkbenchStore.setState({ api: mockApi(vi.fn(), { saveScript }), job: null, log: [] });
    render(<ConsoleTab />);

    typeCode("import src.config as cfg\nprint(cfg.OUT)");

    fireEvent.click(screen.getByRole("button", { name: /Scripts/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Save as/ }));
    fireEvent.change(screen.getByLabelText("Script name to save"), { target: { value: "offline" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await vi.waitFor(() => expect(saveScript).toHaveBeenCalled());
    await vi.waitFor(() => {
      expect(useWorkbenchStore.getState().log.join("\n")).toContain("kept it in this browser instead");
    });
  });

  it("clears the output pane", async () => {
    const exec = vi.fn().mockResolvedValue(jobFixture());
    useWorkbenchStore.setState({ api: mockApi(exec), log: ["before"] });

    render(<ConsoleTab />);
    typeCode();
    fireEvent.click(screen.getByRole("button", { name: /Run/ }));
    await vi.waitFor(() => expect(exec).toHaveBeenCalled());
    useWorkbenchStore.setState({ log: ["before", "output line"] });
    await vi.waitFor(() => expect(screen.getByText("output line")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: /clear/ }));
    expect(screen.queryByText("output line")).toBeNull();
  });
});

describe("highlightPython", () => {
  it("colours keywords, strings, comments and numbers", () => {
    const html = highlightPython("import src.config as cfg  # the engine\nx = 42");
    expect(html).toContain("color:#ff7b72"); // keyword
    expect(html).toContain("color:#7d8590"); // comment
    expect(html).toContain("color:#79c0ff"); // number
    expect(html).toContain("src.config");
  });

  it("escapes markup in code so it can never inject HTML", () => {
    const html = highlightPython('<script>alert(1)</script> & "quoted"');
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&amp;");
    expect(html).toContain("color:#7ee787"); // string token
  });

  it("opens find with Ctrl+F and reports matches", async () => {
    render(<ConsoleTab />);
    const editor = screen.getByRole("textbox", { name: "Python code to run in the engine" }) as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: "print(cfg.OUT)\nprint(cfg.OUT)" } });
    fireEvent.keyDown(editor, { key: "f", ctrlKey: true });
    const find = await screen.findByLabelText("Find in code");
    fireEvent.change(find, { target: { value: "cfg.OUT" } });
    expect(screen.getByText("1/2")).toBeTruthy();
    fireEvent.keyDown(find, { key: "Enter" });
    expect(editor.selectionStart).toBeGreaterThan(0);
  });

  it("smart-indents after a colon and dedents on backspace", () => {
    expect(indentForNextLine("for path in files:")).toBe("    ");
    expect(indentForNextLine("    if x:")).toBe("        ");
    expect(indentForNextLine("    y = 1")).toBe("    ");
    expect(backspaceIndent("        x", 8)).toEqual({ text: "    x", caret: 4 });
    expect(backspaceIndent("abc", 3)).toBeNull();
  });

  it("completes unique word prefixes and declines ambiguous ones", () => {
    expect(completePythonToken("print(cfg.O)", 11)).toEqual({ start: 6, word: "cfg.OUT" });
    expect(completePythonToken("x = cfg.S", 9)).toBeNull();
    expect(completePythonToken("no match here", 5)).toBeNull();
  });

  it("handles f-strings and triple-quoted strings as single tokens", () => {
    const html = highlightPython('print(f"value {x}")\n"""multi\nline"""');
    expect(html).toContain("color:#7ee787");
    expect(html).toContain("multi");
  });
});
