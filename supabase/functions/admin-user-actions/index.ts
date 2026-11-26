/**
 * Edge Function: admin-user-actions
 * ----------------------------------
 * Platform-administrator account actions that need the service role:
 *   - suspend / unsuspend  → bans (or lifts the ban on) the auth user and
 *     mirrors the status onto public.profiles via admin_set_user_status
 *   - delete               → removes workspaces the user owns (cascades),
 *     then deletes the auth user
 *   - reset_password       → generates a recovery link the admin can send
 *
 * Authorization: the caller must be a signed-in platform administrator
 * (profiles.is_platform_admin). Every action is written to audit.activity_log.
 */

import { corsHeaders, json, adminClient, getCaller } from "../_shared/supabase.ts";

type Action = "suspend" | "unsuspend" | "delete" | "reset_password";

const BAN_FOREVER = "876000h"; // ~100 years; "none" lifts a ban

export const ACTIONS: readonly Action[] = ["suspend", "unsuspend", "delete", "reset_password"];

export type ValidatedRequest =
  | { ok: true; action: Action; userId: string; reason: string | null }
  | { ok: false; status: number; error: string };

/**
 * Validate the request body for an admin user action. Pure so it can be unit
 * tested without a request or a database.
 */
export function validateUserAction(body: unknown, callerId: string): ValidatedRequest {
  if (typeof body !== "object" || body === null) {
    return { ok: false, status: 400, error: "invalid JSON body" };
  }
  const { action, userId, reason } = body as { action?: unknown; userId?: unknown; reason?: unknown };
  if (typeof action !== "string" || typeof userId !== "string" || !userId) {
    return { ok: false, status: 400, error: "action and userId are required" };
  }
  if (!ACTIONS.includes(action as Action)) {
    return { ok: false, status: 400, error: `unknown action: ${action}` };
  }
  const cleanReason = typeof reason === "string" ? reason.trim() : "";
  if (action === "suspend" && cleanReason.length < 3) {
    return { ok: false, status: 400, error: "a suspension needs a written reason" };
  }
  if (userId === callerId && action !== "reset_password") {
    return { ok: false, status: 400, error: "you cannot perform this action on yourself" };
  }
  return { ok: true, action: action as Action, userId, reason: cleanReason || null };
}

async function requirePlatformAdmin(admin: ReturnType<typeof adminClient>, callerId: string) {
  const { data, error } = await admin
    .from("profiles")
    .select("id, is_platform_admin, status")
    .eq("id", callerId)
    .maybeSingle();
  if (error) throw error;
  if (!data?.is_platform_admin) {
    return null;
  }
  return data;
}

async function auditLog(
  admin: ReturnType<typeof adminClient>,
  targetId: string,
  action: string,
  details: Record<string, unknown>,
) {
  // audit.activity_log lives in the audit schema, so it is written through the
  // admin-gated RPC rather than a direct table insert.
  const { error } = await admin.rpc("admin_log_action", {
    p_entity_table: "auth.users",
    p_entity_id: targetId,
    p_action: action,
    p_details: details,
  });
  if (error) throw error;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ error: "method not allowed" }, 405);
  }

  const caller = await getCaller(req);
  if (!caller) {
    return json({ error: "authentication required" }, 401);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid JSON body" }, 400);
  }

  const parsed = validateUserAction(body, caller.id);
  if (!parsed.ok) {
    return json({ error: parsed.error }, parsed.status);
  }
  const { action, userId, reason } = parsed;

  const admin = adminClient();
  const callerProfile = await requirePlatformAdmin(admin, caller.id);
  if (!callerProfile) {
    return json({ error: "platform administrator access required" }, 403);
  }

  // The target must exist and must not be another platform admin (no lockouts).
  const { data: target, error: targetErr } = await admin
    .from("profiles")
    .select("id, email, is_platform_admin, status")
    .eq("id", userId)
    .maybeSingle();
  if (targetErr) throw targetErr;
  if (!target) {
    return json({ error: "user not found" }, 404);
  }
  if (target.is_platform_admin && action !== "reset_password") {
    return json({ error: "platform administrators cannot be suspended or deleted" }, 403);
  }

  try {
    if (action === "suspend") {
      const { error: banErr } = await admin.auth.admin.updateUserById(userId, {
        ban_duration: BAN_FOREVER,
      });
      if (banErr) throw banErr;
      const { error: rpcErr } = await admin.rpc("admin_set_user_status", {
        p_user_id: userId,
        p_status: "suspended",
        p_reason: reason,
      });
      if (rpcErr) throw rpcErr;
      await auditLog(admin, userId, "admin_suspend_user", { reason });
      return json({ ok: true, status: "suspended" });
    }

    if (action === "unsuspend") {
      const { error: unbanErr } = await admin.auth.admin.updateUserById(userId, {
        ban_duration: "none",
      });
      if (unbanErr) throw unbanErr;
      const { error: rpcErr } = await admin.rpc("admin_set_user_status", {
        p_user_id: userId,
        p_status: "active",
        p_reason: null,
      });
      if (rpcErr) throw rpcErr;
      await auditLog(admin, userId, "admin_unsuspend_user", {});
      return json({ ok: true, status: "active" });
    }

    if (action === "delete") {
      // Remove owned workspaces first (cascades to their data), then the
      // auth user, which cascades to profiles and memberships.
      const { error: wsErr } = await admin
        .from("workspaces")
        .delete()
        .eq("owner_user_id", userId);
      if (wsErr) throw wsErr;
      const { error: delErr } = await admin.auth.admin.deleteUser(userId);
      if (delErr) throw delErr;
      await auditLog(admin, userId, "admin_delete_user", { reason: reason ?? null });
      return json({ ok: true, status: "deleted" });
    }

    // reset_password: mint a recovery link the admin can deliver out of band.
    const email = target.email;
    if (!email) {
      return json({ error: "user has no email on file" }, 422);
    }
    const { data: link, error: linkErr } = await admin.auth.admin.generateLink({
      type: "recovery",
      email,
    });
    if (linkErr) throw linkErr;
    await auditLog(admin, userId, "admin_reset_password", {});
    return json({ ok: true, recovery_link: link.properties.action_link });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return json({ error: message }, 500);
  }
});
