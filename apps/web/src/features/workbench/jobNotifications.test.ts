/**
 * Job notifications: every engine job that finishes (done or error) while the
 * LogConsole is mounted is also posted to the app's Notifications, so the event
 * survives the sandbox console being closed.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { createNotification, engineWorkspaceId, getCurrentUser } = vi.hoisted(() => ({
  createNotification: vi.fn(),
  engineWorkspaceId: vi.fn(),
  getCurrentUser: vi.fn(),
}));

vi.mock("@/lib/repositories/notifications", () => ({
  createNotification: (...args: unknown[]) => createNotification(...args),
}));

vi.mock("@/lib/activeWorkspace", () => ({
  engineWorkspaceId: () => engineWorkspaceId(),
}));

vi.mock("@/lib/auth/session", () => ({
  getCurrentUser: () => getCurrentUser(),
}));

import { jobNotificationText, postJobNotification } from "./jobNotifications";
import type { JobInfo } from "./types";

function makeJob(overrides: Partial<JobInfo> = {}): JobInfo {
  return {
    id: "job-1",
    kind: "fetch",
    title: "Fetch DEM",
    status: "done",
    error: null,
    started: 1,
    finished: 2,
    events: 3,
    dropped: 0,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  engineWorkspaceId.mockReturnValue("ws-1");
  getCurrentUser.mockResolvedValue({ id: "user-1" });
  createNotification.mockResolvedValue({});
});

describe("jobNotificationText", () => {
  it("says finished for a done job, with the job line as body", () => {
    expect(jobNotificationText(makeJob({ status: "done" }))).toEqual({
      title: "Fetch DEM finished",
      body: "Job job-1 (fetch) done",
    });
  });

  it("says failed and carries the engine's error for an errored job", () => {
    expect(
      jobNotificationText(makeJob({ status: "error", error: "engine exploded" })),
    ).toEqual({
      title: "Fetch DEM failed",
      body: "engine exploded",
    });
  });

  it("falls back to the job line when an errored job has no error text", () => {
    expect(jobNotificationText(makeJob({ status: "error", error: null })).body).toBe(
      "Job job-1 (fetch) error",
    );
  });
});

describe("postJobNotification", () => {
  it("posts a done job to the notifications table with job metadata", async () => {
    await postJobNotification(makeJob({ status: "done" }));

    expect(createNotification).toHaveBeenCalledTimes(1);
    expect(createNotification).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      userId: "user-1",
      title: "Fetch DEM finished",
      body: "Job job-1 (fetch) done",
      metadata: { jobId: "job-1", kind: "fetch", status: "done" },
    });
  });

  it("posts an errored job with its error as the body", async () => {
    await postJobNotification(makeJob({ status: "error", error: "boom", kind: "dossier" }));

    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Fetch DEM failed",
        body: "boom",
        metadata: { jobId: "job-1", kind: "dossier", status: "error" },
      }),
    );
  });

  it("no-ops when there is no active workspace", async () => {
    engineWorkspaceId.mockReturnValue(null);

    await postJobNotification(makeJob());

    expect(createNotification).not.toHaveBeenCalled();
  });

  it("no-ops when there is no signed-in user", async () => {
    getCurrentUser.mockResolvedValue(null);

    await postJobNotification(makeJob());

    expect(createNotification).not.toHaveBeenCalled();
  });

  it("swallows a createNotification failure and only warns", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    createNotification.mockRejectedValue(new Error("RLS denied"));

    await expect(postJobNotification(makeJob())).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("swallows a failure while resolving workspace or user", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    engineWorkspaceId.mockImplementation(() => {
      throw new Error("workspace module broken");
    });

    await expect(postJobNotification(makeJob())).resolves.toBeUndefined();

    expect(createNotification).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
