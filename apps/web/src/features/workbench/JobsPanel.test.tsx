/**
 * The job list in the panel: the store's jobs, newest first — title, kind, a
 * status chip, how long ago it finished and the engine's error line when it
 * failed — with Refresh re-reading the engine's history through the store.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import JobsPanel from "./JobsPanel";
import type { JobInfo } from "./types";
import { useWorkbenchStore } from "./workbench-store";

function makeJob(overrides: Partial<JobInfo> = {}): JobInfo {
  return {
    id: "job-1",
    kind: "fetch",
    title: "Fetch missing layers",
    status: "done",
    error: null,
    started: 1_700_000_000_000,
    finished: 1_700_000_060_000,
    events: 4,
    dropped: 0,
    ...overrides,
  };
}

/** Fixtures sit a fixed distance behind now, so the relative times are stable. */
const minutesAgo = (minutes: number) => Date.now() - minutes * 60_000;

describe("JobsPanel", () => {
  let loadJobs: Mock<() => Promise<void>>;

  beforeEach(() => {
    loadJobs = vi.fn<() => Promise<void>>(async () => undefined);
    useWorkbenchStore.setState({ jobs: [], loadJobs });
  });

  it("lists the store's jobs with kind, status chip, finish time and error", async () => {
    useWorkbenchStore.setState({
      jobs: [
        makeJob({ started: minutesAgo(30), finished: minutesAgo(25) }),
        makeJob({
          id: "job-2",
          kind: "indices",
          title: "NDVI",
          status: "running",
          started: minutesAgo(10),
          finished: null,
        }),
        makeJob({
          id: "job-3",
          kind: "dossier",
          title: "Generate dossier",
          status: "error",
          error: "provider 503",
          started: minutesAgo(5),
          finished: minutesAgo(4),
        }),
      ],
    });
    render(<JobsPanel />);

    expect(await screen.findByText("Fetch missing layers")).toBeInTheDocument();
    expect(screen.getByText("NDVI")).toBeInTheDocument();
    expect(screen.getByText("Generate dossier")).toBeInTheDocument();
    expect(screen.getByText("done")).toBeInTheDocument();
    expect(screen.getByText("running")).toBeInTheDocument();
    expect(screen.getByText("error")).toBeInTheDocument();
    expect(screen.getByText(/fetch · finished 25 minutes ago/)).toBeInTheDocument();
    expect(screen.getByText("indices")).toBeInTheDocument();
    expect(screen.getByText("provider 503")).toBeInTheDocument();
  });

  it("puts the newest job at the top", () => {
    // Handed over oldest first: the panel orders them, it does not trust the
    // order it was given.
    useWorkbenchStore.setState({
      jobs: [
        makeJob({ id: "job-old", title: "Older fetch", started: minutesAgo(40) }),
        makeJob({ id: "job-new", title: "Newer fetch", started: minutesAgo(2) }),
      ],
    });
    render(<JobsPanel />);

    const rows = screen.getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText("Newer fetch")).toBeInTheDocument();
    expect(within(rows[1]).getByText("Older fetch")).toBeInTheDocument();
  });

  it("says how long a job has been finished, and nothing when it has not", () => {
    useWorkbenchStore.setState({
      jobs: [
        makeJob({ finished: minutesAgo(1) }),
        makeJob({
          id: "job-2",
          kind: "clip",
          title: "Clip to AOI",
          status: "queued",
          started: null,
          finished: null,
        }),
      ],
    });
    render(<JobsPanel />);

    expect(screen.getByText(/finished 1 minute ago/)).toBeInTheDocument();
    expect(screen.getByText("clip")).toBeInTheDocument();
    expect(screen.getByText("queued")).toBeInTheDocument();
  });

  it("shows the engine's own error line for a failed job", () => {
    useWorkbenchStore.setState({
      jobs: [
        makeJob({ status: "error", error: "provider 503: Sentinel-2 tile unavailable" }),
      ],
    });
    render(<JobsPanel />);

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("provider 503: Sentinel-2 tile unavailable");
    expect(screen.getByText("error")).toBeInTheDocument();
  });

  it("shows an empty state when there are no jobs", async () => {
    render(<JobsPanel />);

    expect(await screen.findByText(/No jobs yet/i)).toBeInTheDocument();
  });

  it("refresh re-reads the job list", async () => {
    render(<JobsPanel />);
    // The panel reads the list once on mount.
    await waitFor(() => expect(loadJobs).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "Refresh the job list" }));

    await waitFor(() => expect(loadJobs).toHaveBeenCalledTimes(2));
  });
});
