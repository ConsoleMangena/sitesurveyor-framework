/**
 * Daily notification email digest — pure builders, unit-tested, shared by the
 * `notification-digest` edge function. The function itself only does I/O:
 * fetch unread notifications, group them per user, respect the workspace's
 * email_notifications preference, and hand each digest to the email provider.
 */

export interface DigestNotification {
  id: string;
  title: string;
  body: string | null;
  created_at: string;
  workspaceName: string | null;
}

export interface DigestUser {
  userId: string;
  email: string;
  name: string | null;
}

export interface DigestEmail {
  subject: string;
  html: string;
  text: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/** A notification row as the digest query returns it, flattened. */
export interface DigestSourceRow {
  id: string;
  title: string;
  body: string | null;
  created_at: string;
  user_id: string;
  workspace_id: string;
  workspace_name: string | null;
}

export interface DigestProfileRow {
  id: string;
  email: string | null;
  full_name: string | null;
  email_notifications: boolean | null;
}

/**
 * Decides who gets what: both switches must allow email.
 *
 * The workspace preference lives in `workspace_settings.settings.notify_email`
 * and the user's in `profiles.email_notifications`; unset means on, matching
 * the defaults both screens show. A user who turned email off appears in
 * `skippedOptedOut` so the run can say so instead of looking broken.
 */
export function planDigest(
  rows: DigestSourceRow[],
  workspacePrefs: ReadonlyMap<string, boolean | null | undefined>,
  profiles: ReadonlyMap<string, DigestProfileRow | undefined>,
): { byUser: Map<string, DigestNotification[]>; skippedOptedOut: string[] } {
  const optedOut = new Set<string>();
  const flattened = rows.map((row) => {
    const workspaceAllows = workspacePrefs.get(row.workspace_id) !== false;
    const userAllows = profiles.get(row.user_id)?.email_notifications !== false;
    if (!userAllows) optedOut.add(row.user_id);
    return {
      id: row.id,
      title: row.title,
      body: row.body,
      created_at: row.created_at,
      user_id: row.user_id,
      workspace_name: row.workspace_name,
      email_notifications: workspaceAllows && userAllows,
    };
  });
  return { byUser: groupUnreadByUser(flattened), skippedOptedOut: [...optedOut] };
}

/**
 * Groups unread notification rows per user. Rows whose workspace opted out of
 * email (`emailNotifications === false`) are dropped; a user with no rows left
 * gets no digest. Pure so it is unit-tested directly.
 */
export function groupUnreadByUser(
  rows: Array<{
    id: string;
    title: string;
    body: string | null;
    created_at: string;
    user_id: string;
    workspace_name: string | null;
    email_notifications: boolean | null;
  }>,
): Map<string, DigestNotification[]> {
  const byUser = new Map<string, DigestNotification[]>();
  for (const row of rows) {
    if (row.email_notifications === false) continue;
    const list = byUser.get(row.user_id) ?? [];
    list.push({
      id: row.id,
      title: row.title,
      body: row.body,
      created_at: row.created_at,
      workspaceName: row.workspace_name,
    });
    byUser.set(row.user_id, list);
  }
  return byUser;
}

/** Builds the digest email (subject + html + text) for one user. */
export function buildDigestEmail(
  user: DigestUser,
  items: DigestNotification[],
  appUrl: string,
): DigestEmail {
  const count = items.length;
  const subject =
    count === 1
      ? "1 unread notification on SiteSurveyor"
      : `${count} unread notifications on SiteSurveyor`;

  const rowsHtml = items
    .map((item) => {
      const ws = item.workspaceName ? ` · ${escapeHtml(item.workspaceName)}` : "";
      const body = item.body ? `<p style="margin:2px 0 0;color:#64748b;font-size:13px;">${escapeHtml(item.body)}</p>` : "";
      return `<li style="margin:0 0 10px;"><strong>${escapeHtml(item.title)}</strong><span style="color:#94a3b8;font-size:12px;">${ws}</span>${body}</li>`;
    })
    .join("");

  const html = `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#0f172a;max-width:560px;margin:0 auto;">
    <h1 style="font-size:18px;">Your daily SiteSurveyor digest</h1>
    <p style="color:#64748b;font-size:14px;">Hi ${escapeHtml(user.name ?? user.email)}, here ${count === 1 ? "is" : "are"} your unread notification${count === 1 ? "" : "s"}:</p>
    <ul style="padding-left:18px;font-size:14px;">${rowsHtml}</ul>
    <p style="margin-top:18px;"><a href="${escapeHtml(appUrl)}/notifications" style="background:#d92d20;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none;font-size:14px;">Open the inbox</a></p>
    <p style="color:#94a3b8;font-size:12px;margin-top:24px;">You receive this because your workspace has email notifications on. Turn them off in Workspace settings.</p>
  </body></html>`;

  const text = [
    `Your daily SiteSurveyor digest — ${count} unread notification${count === 1 ? "" : "s"}:`,
    "",
    ...items.map((item) => `- ${item.title}${item.workspaceName ? ` (${item.workspaceName})` : ""}${item.body ? `: ${item.body}` : ""}`),
    "",
    `Open the inbox: ${appUrl}/notifications`,
  ].join("\n");

  return { subject, html, text };
}
