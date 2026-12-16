/**
 * The activity bar: one labelled icon per sidebar view, the view that is out
 * marked, and the foot's job badge opening the panel's job list.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import ActivityBar from "./ActivityBar";
import type { JobInfo } from "./types";
import { useWorkbenchStore } from "./workbench-store";
import { SIDEBAR_TITLES, SIDEBAR_VIEWS, useWorkspaceLayout } from "./workspaceLayout";

function makeJob(overrides: Partial<JobInfo> = {}): JobInfo {
  return {
    id: "job-1",
    kind: "fetch",
    title: "Fetch missing layers",
    status: "running",
    error: null,
    started: 1_700_000_000_000,
    finished: null,
    events: 2,
    dropped: 0,
    ...overrides,
  };
}

describe("ActivityBar", () => {
  beforeEach(() => {
    useWorkspaceLayout.setState({
      sidebarView: "explorer",
      sidebarOpen: true,
      panelOpen: true,
      panelTab: "output",
    });
    useWorkbenchStore.setState({ job: null });
  });

  it("gives every view an icon with its own label", () => {
    render(<ActivityBar />);

    for (const view of SIDEBAR_VIEWS) {
      const button = screen.getByRole("button", { name: SIDEBAR_TITLES[view] });
      expect(button.getAttribute("title")).toBe(SIDEBAR_TITLES[view]);
    }
  });

  it("marks the view that is out and nothing else", () => {
    useWorkspaceLayout.setState({ sidebarView: "layers", sidebarOpen: true });
    render(<ActivityBar />);

    expect(screen.getByRole("button", { name: "Layers" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(screen.getByRole("button", { name: "Scripts" }).getAttribute("aria-pressed")).toBe(
      "false",
    );
  });

  it("marks nothing when the sidebar is folded", () => {
    useWorkspaceLayout.setState({ sidebarView: "layers", sidebarOpen: false });
    render(<ActivityBar />);

    for (const view of SIDEBAR_VIEWS) {
      expect(
        screen.getByRole("button", { name: SIDEBAR_TITLES[view] }).getAttribute("aria-pressed"),
      ).toBe("false");
    }
  });

  it("folds the sidebar when the view already out is clicked again", () => {
    render(<ActivityBar />);

    fireEvent.click(screen.getByRole("button", { name: "Scripts" }));

    expect(useWorkspaceLayout.getState().sidebarOpen).toBe(false);
    expect(useWorkspaceLayout.getState().sidebarView).toBe("explorer");
  });

  it("switches the sidebar to another view and opens it", () => {
    useWorkspaceLayout.setState({ sidebarOpen: false });
    render(<ActivityBar />);

    fireEvent.click(screen.getByRole("button", { name: "Layers" }));

    expect(useWorkspaceLayout.getState().sidebarView).toBe("layers");
    expect(useWorkspaceLayout.getState().sidebarOpen).toBe(true);
  });

  it("gives the two history views their own icons, not a borrowed one", () => {
    render(<ActivityBar />);

    const runs = screen.getByRole("button", { name: "Runs" });
    const outcomes = screen.getByRole("button", { name: "Outcomes" });
    expect(runs.querySelector("svg")?.getAttribute("class")).toContain("lucide-clipboard-list");
    expect(outcomes.querySelector("svg")?.getAttribute("class")).toContain("lucide-target");
  });

  it("opens the runs and outcomes views", () => {
    render(<ActivityBar />);

    fireEvent.click(screen.getByRole("button", { name: "Runs" }));
    expect(useWorkspaceLayout.getState().sidebarView).toBe("runs");
    expect(useWorkspaceLayout.getState().sidebarOpen).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Outcomes" }));
    expect(useWorkspaceLayout.getState().sidebarView).toBe("outcomes");
  });

  it("puts the time series view after Outcomes, with a chart of its own", () => {
    render(<ActivityBar />);

    // The bar's order is the app's order: history views read left to right, and
    // Engine stays last.
    const labels = screen
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label"));
    expect(labels.indexOf("Time series")).toBe(labels.indexOf("Outcomes") + 1);
    expect(labels.indexOf("Engine")).toBeGreaterThan(labels.indexOf("Time series"));

    const series = screen.getByRole("button", { name: "Time series" });
    expect(series.querySelector("svg")?.getAttribute("class")).toContain("lucide-chart-line");
    expect(series.getAttribute("title")).toBe("Time series");
  });

  it("opens the time series view", () => {
    render(<ActivityBar />);

    fireEvent.click(screen.getByRole("button", { name: "Time series" }));

    expect(useWorkspaceLayout.getState().sidebarView).toBe("timeseries");
    expect(useWorkspaceLayout.getState().sidebarOpen).toBe(true);
    expect(
      screen.getByRole("button", { name: "Time series" }).getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("opens the Jobs tab from the foot's job badge", () => {
    render(<ActivityBar />);

    fireEvent.click(screen.getByRole("button", { name: "Show the job history" }));

    expect(useWorkspaceLayout.getState().panelTab).toBe("jobs");
    expect(useWorkspaceLayout.getState().panelOpen).toBe(true);
  });

  it("spins while a job is running and names it in the title", () => {
    useWorkbenchStore.setState({ job: makeJob() });
    render(<ActivityBar />);

    const badge = screen.getByRole("button", { name: "Show the running job" });
    expect(badge.getAttribute("title")).toBe("Fetch missing layers · running");
    expect(badge.querySelector("svg")?.getAttribute("class")).toContain("animate-spin");
    expect(badge.querySelector("svg")?.getAttribute("class")).toContain("lucide-loader-2");
  });

  it("shows the history icon when nothing is running", () => {
    useWorkbenchStore.setState({ job: makeJob({ status: "done", finished: 1_700_000_060_000 }) });
    render(<ActivityBar />);

    const badge = screen.getByRole("button", { name: "Show the job history" });
    expect(badge.getAttribute("title")).toBe("Fetch missing layers · done");
    expect(badge.querySelector("svg")?.getAttribute("class")).toContain("lucide-history");
  });
});
