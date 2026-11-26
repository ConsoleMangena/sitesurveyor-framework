-- Security hardening from the Sunfire review (20261125 run).
--
-- 1. notifications: record who sent each notification and pin the INSERT
--    policy to it. Previously any workspace member could insert a notification
--    with arbitrary title/body/metadata for any other member of the same
--    workspace (spoofed "system" content). actor_id defaults to auth.uid(),
--    so the policy can require the row to be attributed to the caller.
--    Service-role writers (edge functions) bypass RLS and may leave it null.
--
-- 2. admin_workspace_summary already raises for non-admins in the base
--    schema; supabase/tests/database pins that gate so a future
--    CREATE OR REPLACE cannot silently drop it.

alter table public.notifications
  add column if not exists actor_id uuid default auth.uid();

comment on column public.notifications.actor_id is 'auth.uid() of the member who created the notification; INSERT policy requires it to match the caller.';

drop policy if exists "notifications_insert_workspace_member" on public.notifications;

create policy "notifications_insert_own_actor"
  on public.notifications for insert
  to authenticated
  with check (
    actor_id = auth.uid()
    and public.is_workspace_member(workspace_id)
    and exists (
      select 1
      from public.workspace_members recipient
      where recipient.workspace_id = notifications.workspace_id
        and recipient.user_id = notifications.user_id
        and recipient.status in ('active', 'invited')
    )
  );
