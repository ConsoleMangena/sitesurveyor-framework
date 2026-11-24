-- Workspace preference switches stored in workspace_settings.settings now
-- gate team invitations:
--
--   settings->>'allow_team_invites'      (default true)  — active members may
--       create invitations for non-privileged roles; owner/admin invites are
--       still governed by the existing manager policy.
--   settings->>'require_admin_approval'  (default false) — invitations sent by
--       a non-manager join the workspace as "pending" instead of "active".

-- Members may create invitations when the workspace allows team invites.
-- Privileged roles stay manager-only via the existing manage policy; for
-- INSERT, permissive policies OR together, so this only widens access for
-- non-owner/non-admin roles.
CREATE POLICY "workspace_invitations_insert_member"
  ON "public"."workspace_invitations"
  FOR INSERT TO "authenticated"
  WITH CHECK (
    "role" NOT IN ('owner'::"public"."workspace_member_role", 'admin'::"public"."workspace_member_role")
    AND "public"."is_workspace_member"("workspace_id")
    AND coalesce((
      SELECT ("ws"."settings" ->> 'allow_team_invites')::boolean
      FROM "public"."workspace_settings" "ws"
      WHERE "ws"."workspace_id" = "public"."workspace_invitations"."workspace_id"
    ), true)
  );

-- Members can read the pending invitations of their own workspace (needed
-- after inserting one, and for team transparency). Managers keep their
-- existing select policy; permissive SELECT policies OR together.
CREATE POLICY "workspace_invitations_select_member"
  ON "public"."workspace_invitations"
  FOR SELECT TO "authenticated"
  USING ("public"."is_workspace_member"("workspace_id"));

-- Accepting an invitation: when the workspace requires admin approval and the
-- invitation was sent by someone who is not an owner/admin, the membership
-- starts as "pending" (not visible as a workspace member yet) until a manager
-- activates it.
CREATE OR REPLACE FUNCTION "public"."accept_workspace_invitation"("target_invitation_token" "uuid") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_user_id uuid;
  v_user_email text;
  v_invitation public.workspace_invitations%rowtype;
  v_require_approval boolean;
  v_inviter_role public.workspace_member_role;
  v_status public.workspace_member_status;
begin
  v_user_id := auth.uid();

  if v_user_id is null then
    raise exception 'Authentication required.';
  end if;

  select email
  into v_user_email
  from auth.users
  where id = v_user_id;

  select *
  into v_invitation
  from public.workspace_invitations
  where invitation_token = target_invitation_token
    and accepted_at is null
    and expires_at > now();

  if v_invitation.id is null then
    raise exception 'Invitation is invalid or expired.';
  end if;

  if not public.is_business_workspace(v_invitation.workspace_id) then
    raise exception 'Workspace invitations are only available for business workspaces.';
  end if;

  if lower(coalesce(v_user_email, '')) <> lower(v_invitation.email) then
    raise exception 'Invitation email does not match the signed-in user.';
  end if;

  select coalesce((s.settings ->> 'require_admin_approval')::boolean, false)
  into v_require_approval
  from public.workspace_settings s
  where s.workspace_id = v_invitation.workspace_id;

  select wm.role
  into v_inviter_role
  from public.workspace_members wm
  where wm.workspace_id = v_invitation.workspace_id
    and wm.user_id = v_invitation.invited_by;

  v_status := case
    when v_require_approval and v_inviter_role not in ('owner', 'admin') then 'pending'::public.workspace_member_status
    else 'active'::public.workspace_member_status
  end;

  insert into public.workspace_members (
    workspace_id,
    user_id,
    role,
    status,
    invited_at,
    joined_at
  )
  values (
    v_invitation.workspace_id,
    v_user_id,
    v_invitation.role,
    v_status,
    v_invitation.created_at,
    case when v_status = 'active' then now() else null end
  )
  on conflict (workspace_id, user_id) do update
    set role = excluded.role,
        status = excluded.status,
        invited_at = coalesce(public.workspace_members.invited_at, excluded.invited_at),
        joined_at = coalesce(public.workspace_members.joined_at, excluded.joined_at, case when excluded.status = 'active' then now() else null end),
        updated_at = now();

  update public.workspace_invitations
  set accepted_at = now()
  where id = v_invitation.id;

  return v_invitation.workspace_id;
end;
$$;

ALTER FUNCTION "public"."accept_workspace_invitation"("target_invitation_token" "uuid") OWNER TO "postgres";
