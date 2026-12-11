/**
 * Console tab tests: the run button posts the editor's code through the
 * store's job flow, and the tab explains the contract it runs under.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import ConsoleTab from "./ConsoleTab";
import { useWorkbenchStore } from "./workbench-store";
import type { EngineApi } from "./engineApi";

function mockApi(exec = vi.fn()) {
  return { exec } as unknown as EngineApi;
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
    expect(screen.getByRole("textbox", { name: "Python code to run in the engine" })).toBeTruthy();
    // The contract appears in the header hint and in the default snippet.
    expect(screen.getAllByText(/import src\.config as cfg/).length).toBeGreaterThanOrEqual(1);
  });

  it("runs the code through the job flow when Run is clicked", async () => {
    const exec = vi.fn().mockResolvedValue({
      id: "job1",
      kind: "exec",
      title: "Console",
      status: "queued",
      error: null,
      started: null,
      finished: null,
      events: 0,
      dropped: 0,
    });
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

  it("disables Run while a job is running", () => {
    useWorkbenchStore.setState({
      job: {
        id: "running1",
        kind: "exec",
        title: "Console",
        status: "running",
        error: null,
        started: 1,
        finished: null,
        events: 3,
        dropped: 0,
      },
    });
    render(<ConsoleTab />);
    expect(screen.getByRole("button", { name: /Run/ })).toBeDisabled();
  });

  it("shows the last console outcome", () => {
    useWorkbenchStore.setState({
      job: {
        id: "done1",
        kind: "exec",
        title: "Console",
        status: "done",
        error: null,
        started: 1,
        finished: 2,
        events: 5,
        dropped: 0,
      },
    });
    render(<ConsoleTab />);
    expect(screen.getByText(/new artifacts are in the layer tree/)).toBeTruthy();
  });
});
