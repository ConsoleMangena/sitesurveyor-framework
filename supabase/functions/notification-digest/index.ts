/**
 * Edge Function: notification-digest
 * -----------------------------------
 * Sends each user a daily email digest of their unread workspace notifications.
 *
 * Authorization: the caller must present the project's service key (this is how
 * the pg_cron schedule invokes it; either the legacy service_role JWT or the
 * new sb_secret key, whichever the project is configured with), or be a
 * signed-in platform admin (manual runs).
 *
 * Behaviour:
 *   1. Loads unread notifications with their workspace name, the workspace's
 *      `notify_email` preference (`workspace_settings.settings`) and the user's
 *      own `profiles.email_notifications` switch. Both must allow email.
 *   2. Groups them per user; users left with zero items get no email, and rows
 *      already sent in an earlier digest are skipped so nobody is told the same
 *      thing twice.
 *   3. Sends one digest per user through the configured mailer (_shared/
 *      mailer.ts: Resend when RESEND_API_KEY is set, SendGrid when
 *      SENDGRID_API_KEY is). From is MAIL_FROM_EMAIL, falling back to
 *      DIGEST_FROM_EMAIL. With no provider configured it reports what it would
 *      have sent, and marks nothing.
 *   4. Stamps `metadata.digested_at` on the rows it actually sent, so the next
 *      run is about what happened since.
 *
 * Scheduled daily at 07:00 UTC by migration 20261212000000 (pg_cron).
 */

import { corsHeaders, json, adminClient, getCaller, hasServiceKey } from "../_shared/supabase.ts";
import { mailerConfigured, sendEmail } from "../_shared/mailer.ts";
import {
  buildDigestEmail,
  planDigest,
  type DigestNotification,
  type DigestProfileRow,
  type DigestSourceRow,
} from "../_shared/notificationDigest.ts";

function isServiceRole(req: Request): boolean {
  // One implementation of the check for every function: it compares the
  // presented credential with the configured secret in either key format.
  return hasServiceKey(req);
}

async function isPlatformAdmin(admin: ReturnType<typeof adminClient>, userId: string): Promise<boolean> {
  const { data } = await admin
    .from("profiles")
    .select("is_platform_admin")
    .eq("id", userId)
    .maybeSingle();
  return data?.is_platform_admin === true;
}

type NotificationRow = {
  id: string;
  title: string;
  body: string | null;
  created_at: string;
  user_id: string;
  workspace_id: string;
  metadata: Record<string, unknown> | null;
  workspaces: { name?: string } | { name?: string }[] | null;
};

function workspaceName(value: NotificationRow["workspaces"]): string | null {
  if (Array.isArray(value)) return value[0]?.name ?? null;
  return value?.name ?? null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ error: "method not allowed" }, 405);
  }

  const admin = adminClient();

  // Service-role (cron) or a platform admin (manual run) only.
  if (!isServiceRole(req)) {
    const caller = await getCaller(req);
    if (!caller || !(await isPlatformAdmin(admin, caller.id))) {
      return json({ error: "service role or platform admin required" }, 401);
    }
  }

  try {
    const appUrl = (Deno.env.get("APP_URL") ?? "https://sitesurveyor.tech").replace(/\/$/, "");

    const { data: rows, error } = await admin
      .from("notifications")
      .select("id, title, body, created_at, user_id, workspace_id, metadata, workspaces(name)")
      .eq("status", "unread")
      .order("created_at", { ascending: false });
    if (error) throw error;

    const fresh = ((rows ?? []) as NotificationRow[]).filter((row) => !row.metadata?.digested_at);
    if (fresh.length === 0) {
      return json({ ok: true, users: 0, sent: 0, note: "nothing new to digest" });
    }

    // Workspace preference: workspace_settings.settings.notify_email (unset = on).
    const workspaceIds = [...new Set(fresh.map((row) => row.workspace_id))];
    const { data: settingsRows, error: settingsError } = await admin
      .from("workspace_settings")
      .select("workspace_id, settings")
      .in("workspace_id", workspaceIds);
    if (settingsError) throw settingsError;
    const workspacePrefs = new Map<string, boolean | null | undefined>(
      (settingsRows ?? []).map((row) => {
        const settings = (row.settings ?? {}) as Record<string, unknown>;
        return [row.workspace_id as string, settings.notify_email as boolean | undefined];
      }),
    );

    // The user's own switch, and the address to use.
    const userIds = [...new Set(fresh.map((row) => row.user_id))];
    const { data: profileRows, error: profilesError } = await admin
      .from("profiles")
      .select("id, email, full_name, email_notifications")
      .in("id", userIds);
    if (profilesError) throw profilesError;
    const profiles = new Map<string, DigestProfileRow>(
      ((profileRows ?? []) as DigestProfileRow[]).map((row) => [row.id, row]),
    );

    const sources: DigestSourceRow[] = fresh.map((row) => ({
      id: row.id,
      title: row.title,
      body: row.body,
      created_at: row.created_at,
      user_id: row.user_id,
      workspace_id: row.workspace_id,
      workspace_name: workspaceName(row.workspaces),
    }));

    const { byUser, skippedOptedOut } = planDigest(sources, workspacePrefs, profiles);
    if (byUser.size === 0) {
      return json({
        ok: true,
        users: 0,
        sent: 0,
        skippedOptedOut: skippedOptedOut.length,
        note: "every unread item belongs to someone who turned email off",
      });
    }

    // What each row carried before, so marking a digest keeps the rest.
    const metadataById = new Map(fresh.map((row) => [row.id, row.metadata ?? {}]));

    const canSend = mailerConfigured();
    let sent = 0;
    const skippedNoEmail: string[] = [];
    const failures: string[] = [];

    for (const [userId, items] of byUser) {
      const profile = profiles.get(userId);
      const email = profile?.email?.trim() || null;
      if (!email) {
        skippedNoEmail.push(userId);
        continue;
      }
      const digest = buildDigestEmail(
        { userId, email, name: profile?.full_name ?? null },
        items as DigestNotification[],
        appUrl,
      );
      if (!canSend) continue; // dry run: report, mark nothing
      try {
        await sendEmail({ to: email, subject: digest.subject, html: digest.html, text: digest.text });
        sent += 1;
      } catch (cause) {
        failures.push(`${email}: ${cause instanceof Error ? cause.message : String(cause)}`);
        continue;
      }
      // Only rows that actually went out are marked, so a failed send retries.
      const digestRows = items as DigestNotification[];
      for (const item of digestRows) {
        const { error: markError } = await admin
          .from("notifications")
          .update({ metadata: { ...(metadataById.get(item.id) ?? {}), digested_at: new Date().toISOString() } })
          .eq("id", item.id);
        if (markError) failures.push(`could not mark ${item.id} digested: ${markError.message}`);
      }
    }

    return json({
      ok: true,
      users: byUser.size,
      sent,
      dryRun: !canSend,
      skippedNoEmail: skippedNoEmail.length,
      skippedOptedOut: skippedOptedOut.length,
      failures,
    });
  } catch (cause) {
    return json({ error: cause instanceof Error ? cause.message : String(cause) }, 500);
  }
});
