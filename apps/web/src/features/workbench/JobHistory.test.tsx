/**
 * The job history panel lists the store's jobs — title, kind, a status chip,
 * the finish time and the error line when a job failed — and Refresh re-reads
 * the engine's job list through the store.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import JobHistory from "./JobHistory";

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

describe("JobHistory panel", () => {
  let loadJobs: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    loadJobs = vi.fn(async () => undefined);
    useWorkbenchStore.setState({ jobs: [], loadJobs } as never);
  });

  it("lists the store's jobs with kind, status chip, finish time and error", async () => {
    useWorkbenchStore.setState({
      jobs: [
        makeJob(),
        makeJob({ id: "job-2", kind: "indices", title: "NDVI", status: "running", finished: null }),
        makeJob({ id: "job-3", kind: "dossier", title: "Generate dossier", status: "error", error: "provider 503" }),
      ],
    } as never);
    render(<JobHistory />);

    expect(await screen.findByText("Fetch missing layers")).toBeInTheDocument();
    expect(screen.getByText("NDVI")).toBeInTheDocument();
    expect(screen.getByText("Generate dossier")).toBeInTheDocument();
    expect(screen.getByText("done")).toBeInTheDocument();
    expect(screen.getByText("running")).toBeInTheDocument();
    expect(screen.getByText("error")).toBeInTheDocument();
    expect(screen.getByText(/fetch · finished/)).toBeInTheDocument();
    expect(screen.getByText("indices")).toBeInTheDocument();
    expect(screen.getByText("provider 503")).toBeInTheDocument();
  });

  it("refresh re-reads the job list", async () => {
    render(<JobHistory />);
    // The panel reads the list once on mount.
    await waitFor(() => expect(loadJobs).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: /Refresh/ }));
    await waitFor(() => expect(loadJobs).toHaveBeenCalledTimes(2));
  });

  it("shows an empty state when there are no jobs", async () => {
    render(<JobHistory />);
    expect(await screen.findByText(/No jobs yet/i)).toBeInTheDocument();
  });
});
