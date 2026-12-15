/**
 * The panel frame under the editor group: one tab row for the console and the
 * job list, a fold control, and both bodies kept mounted so the console keeps
 * its place while the operator reads the jobs.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import WorkbenchPanel from "./WorkbenchPanel";
import { useWorkbenchStore } from "./workbench-store";
import { useWorkspaceLayout } from "./workspaceLayout";

describe("WorkbenchPanel", () => {
  let loadJobs: Mock<() => Promise<void>>;

  beforeEach(() => {
    loadJobs = vi.fn<() => Promise<void>>(async () => undefined);
    useWorkspaceLayout.setState({ panelOpen: true, panelTab: "output" });
    useWorkbenchStore.setState({
      log: ["engine ready"],
      logSources: ["engine"],
      job: null,
      jobs: [],
      loadJobs,
    });
  });

  it("offers both tabs and shows the console in the Output one", () => {
    render(<WorkbenchPanel />);

    expect(screen.getByRole("tablist", { name: "Panel" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Output" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Jobs" })).toBeInTheDocument();
    expect(screen.getByRole("tabpanel", { name: "Output" })).not.toHaveClass("hidden");
    expect(screen.getByText("engine ready")).toBeInTheDocument();
  });

  it("selects the tab the store holds, and the click follows it", () => {
    render(<WorkbenchPanel />);

    expect(screen.getByRole("tab", { name: "Output" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByRole("tab", { name: "Jobs" }).getAttribute("aria-selected")).toBe("false");

    fireEvent.click(screen.getByRole("tab", { name: "Jobs" }));

    expect(useWorkspaceLayout.getState().panelTab).toBe("jobs");
    expect(screen.getByRole("tab", { name: "Jobs" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "Output" }).getAttribute("aria-selected")).toBe(
      "false",
    );
    expect(screen.getByRole("tabpanel", { name: "Jobs" })).not.toHaveClass("hidden");
    expect(screen.getByRole("tabpanel", { name: "Output" })).toHaveClass("hidden");
  });

  it("opens on the tab the store already has", () => {
    useWorkspaceLayout.setState({ panelTab: "jobs" });
    render(<WorkbenchPanel />);

    expect(screen.getByRole("tab", { name: "Jobs" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel", { name: "Jobs" })).not.toHaveClass("hidden");
    expect(screen.getByRole("tabpanel", { name: "Output" })).toHaveClass("hidden");
  });

  it("keeps the console mounted, only hidden, while Jobs is showing", () => {
    render(<WorkbenchPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Jobs" }));

    // The console is the same instance: it never unmounted, so it keeps its
    // scroll position and the job it has already announced. There is one of it.
    expect(screen.getByText("engine ready")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Script" })).toHaveLength(1);
    expect(screen.getByRole("tabpanel", { name: "Output" })).toHaveClass("hidden");
    expect(screen.getByRole("tabpanel", { name: "Jobs" })).not.toHaveClass("hidden");
  });

  it("folds the panel from its own control", () => {
    render(<WorkbenchPanel />);

    fireEvent.click(screen.getByRole("button", { name: "Hide the panel" }));

    expect(useWorkspaceLayout.getState().panelOpen).toBe(false);
  });

  it("routes the console's own fold through the same control", () => {
    render(<WorkbenchPanel />);

    fireEvent.click(screen.getByRole("button", { name: "Hide output" }));

    expect(useWorkspaceLayout.getState().panelOpen).toBe(false);
  });
});
