/**
 * Console tab tests: the run button posts the editor's code through the
 * store's job flow, the output pane shows that run's lines, and the tab
 * explains the contract it runs under.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import ConsoleTab from "./ConsoleTab";
import { useWorkbenchStore } from "./workbench-store";
import type { EngineApi } from "./engineApi";
import type { JobInfo } from "./types";

function mockApi(exec = vi.fn()) {
  return { exec } as unknown as EngineApi;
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

  it("clears the output pane", async () => {
    const exec = vi.fn().mockResolvedValue(jobFixture());
    useWorkbenchStore.setState({ api: mockApi(exec), log: ["before"] });

    render(<ConsoleTab />);
    fireEvent.click(screen.getByRole("button", { name: /Run/ }));
    await vi.waitFor(() => expect(exec).toHaveBeenCalled());
    useWorkbenchStore.setState({ log: ["before", "output line"] });
    await vi.waitFor(() => expect(screen.getByText("output line")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: /clear/ }));
    expect(screen.queryByText("output line")).toBeNull();
  });
});
