/**
 * Engine job lifecycle events (fetch / run / time-series / dossier done or
 * error) land in the app's Notifications too, not only in the sandbox console.
 *
 * Posting is a side effect of the console seeing a job finish: it must never
 * break the sandbox, so every failure is swallowed here.
 */

import { engineWorkspaceId } from "@/lib/activeWorkspace";
import { getCurrentUser } from "@/lib/auth/session";
import { createNotification } from "@/lib/repositories/notifications";

import type { JobInfo } from "./types";

export function jobNotificationText(job: JobInfo): { title: string; body: string } {
  const title =
    job.status === "done"
      ? `${job.title} finished`
      : job.status === "error"
        ? `${job.title} failed`
        : `${job.title} ${job.status}`;
  const body = job.error ?? `Job ${job.id} (${job.kind}) ${job.status}`;
  return { title, body };
}

/**
 * Insert a notification for the current user about a finished job. No-ops when
 * there is no active workspace or no signed-in user; never rejects.
 */
export async function postJobNotification(job: JobInfo): Promise<void> {
  try {
    const workspaceId = engineWorkspaceId();
    const user = await getCurrentUser();
    if (!workspaceId || !user) return;

    const { title, body } = jobNotificationText(job);
    await createNotification({
      workspaceId,
      userId: user.id,
      title,
      body,
      metadata: { jobId: job.id, kind: job.kind, status: job.status },
    });
  } catch (error) {
    // A failed notification must never surface to or roll back the sandbox.
    console.warn("Failed to post job notification", error);
  }
}
