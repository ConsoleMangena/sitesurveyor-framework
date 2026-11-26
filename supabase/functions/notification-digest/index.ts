/**
 * Edge Function: notification-digest
 * -----------------------------------
 * Sends each user a daily email digest of their unread workspace notifications.
 *
 * Authorization: the caller must present the service-role key (this is how the
 * pg_cron schedule invokes it), or be a signed-in platform admin (manual runs).
 *
 * Behaviour:
 *   1. Loads all unread notifications with their workspace name and the
 *      workspace's email_notifications preference.
 *   2. Groups them per user; workspaces that opted out of email contribute
 *      nothing, and users left with zero items get no email.
 *   3. Sends one digest per user through Resend when RESEND_API_KEY and
 *      DIGEST_FROM_EMAIL are set; otherwise it reports what it would have sent
 *      (useful for cron logs and manual testing).
 *
 * Scheduled daily at 07:00 UTC by migration 20261212000000 (pg_cron).
 */

import { corsHeaders, json, adminClient, getCaller } from "../_shared/supabase.ts";
import {
  buildDigestEmail,
  groupUnreadByUser,
  type DigestNotification,
} from "../_shared/notificationDigest.ts";

function isServiceRole(req: Request): boolean {
  const authHeader = req.headers.get("Authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "");
  const serviceKey =
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SECRET_KEY");
  return Boolean(serviceKey) && token === serviceKey;
}

async function isPlatformAdmin(admin: ReturnType<typeof adminClient>, userId: string): Promise<boolean> {
  const { data } = await admin.from("profiles").select("account_type").eq("user_id", userId).maybeSingle();
  return data?.account_type === "platform_admin";
}

async function sendViaResend(to: string, subject: string, html: string, text: string): Promise<void> {
  const apiKey = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("DIGEST_FROM_EMAIL");
  if (!apiKey || !from) {
    throw new Error("RESEND_API_KEY / DIGEST_FROM_EMAIL not configured");
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ from, to, subject, html, text }),
  });
  if (!res.ok) {
    throw new Error(`Resend returned ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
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
    const appUrl = (Deno.env.get("APP_URL") ?? "https://sqkvhbzgbifvysfhxvrd.supabase.co").replace(/\/$/, "");

    // Unread notifications with workspace name + email preference.
    const { data: rows, error } = await admin
      .from("notifications")
      .select(
        "id, title, body, created_at, user_id, workspaces(name), organizations(email_notifications)",
      )
      .eq("status", "unread")
      .order("created_at", { ascending: false });
    if (error) throw error;

    const flat = (rows ?? []).map((row) => ({
      id: row.id as string,
      title: row.title as string,
      body: (row.body as string | null) ?? null,
      created_at: row.created_at as string,
      user_id: row.user_id as string,
      workspace_name: Array.isArray(row.workspaces)
        ? ((row.workspaces[0] as { name?: string } | undefined)?.name ?? null)
        : ((row.workspaces as { name?: string } | null)?.name ?? null),
      email_notifications: Array.isArray(row.organizations)
        ? ((row.organizations[0] as { email_notifications?: boolean } | undefined)?.email_notifications ?? null)
        : ((row.organizations as { email_notifications?: boolean } | null)?.email_notifications ?? null),
    }));

    const byUser = groupUnreadByUser(flat);
    if (byUser.size === 0) {
      return json({ ok: true, users: 0, sent: 0, note: "no unread notifications" });
    }

    // Resolve emails from auth.users (service role).
    const userIds = [...byUser.keys()];
    const { data: userList, error: usersErr } = await admin.auth.admin.listUsers({
      page: 1,
      perPage: Math.max(userIds.length, 1),
    });
    if (usersErr) throw usersErr;
    const emailById = new Map(
      (userList?.users ?? [])
        .filter((u) => userIds.includes(u.id) && u.email)
        .map((u) => [u.id, { email: u.email as string, name: (u.user_metadata?.name as string | null) ?? null }]),
    );

    const resendConfigured = Boolean(Deno.env.get("RESEND_API_KEY") && Deno.env.get("DIGEST_FROM_EMAIL"));
    let sent = 0;
    const skipped: string[] = [];
    const failures: string[] = [];

    for (const [userId, items] of byUser) {
      const info = emailById.get(userId);
      if (!info) {
        skipped.push(userId);
        continue;
      }
      const digest = buildDigestEmail({ userId, email: info.email, name: info.name }, items as DigestNotification[], appUrl);
      if (!resendConfigured) continue; // dry run: nothing to send through
      try {
        await sendViaResend(info.email, digest.subject, digest.html, digest.text);
        sent += 1;
      } catch (cause) {
        failures.push(`${info.email}: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
    }

    return json({
      ok: true,
      users: byUser.size,
      sent,
      dryRun: !resendConfigured,
      skippedNoEmail: skipped.length,
      failures,
    });
  } catch (cause) {
    return json({ error: cause instanceof Error ? cause.message : String(cause) }, 500);
  }
});
