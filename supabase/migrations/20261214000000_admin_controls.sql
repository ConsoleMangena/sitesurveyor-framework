-- Platform admin controls
-- -----------------------
-- Gives platform administrators the operational levers the admin panel needs:
--   * user moderation (suspend / unsuspend status on profiles; the auth-level
--     ban itself is applied by the admin-user-actions edge function)
--   * workspace member management and workspace deletion
--   * AI credit adjustments (grant / revoke) with a full ledger trail
--   * read access to money, marketplace, EO and transport tables, plus
--     moderation writes (reviews, orders, inquiries, survey runs, bookings)
--   * broadcast notifications and platform settings (banner / maintenance /
--     feature flags)
--   * table counters for the ops page
-- Every function is SECURITY DEFINER and gated on public.is_platform_admin().

-- ── 1. profiles: suspension status ─────────────────────────────────────────
alter table public.profiles
  add column if not exists status text not null default 'active'
    constraint profiles_status_chk check (status in ('active', 'suspended')),
  add column if not exists suspended_at timestamptz,
  add column if not exists suspended_by uuid references public.profiles (id) on delete set null,
  add column if not exists suspension_reason text;

drop policy if exists "profiles_admin_update" on public.profiles;
create policy "profiles_admin_update" on public.profiles
  for update to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

-- ── 2. platform_settings: banner / maintenance / feature flags ─────────────
create table if not exists public.platform_settings (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  description text,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id) on delete set null
);

alter table public.platform_settings enable row level security;

drop policy if exists "platform_settings_public_read" on public.platform_settings;
create policy "platform_settings_public_read" on public.platform_settings
  for select to anon, authenticated using (true);

drop policy if exists "platform_settings_admin_write" on public.platform_settings;
create policy "platform_settings_admin_write" on public.platform_settings
  for all to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

grant select on public.platform_settings to anon, authenticated;
grant insert, update, delete on public.platform_settings to authenticated;

-- ── 3. Admin read policies on operational tables ───────────────────────────
drop policy if exists "admin_select_payments" on public.payments;
create policy "admin_select_payments" on public.payments
  for select to authenticated using (public.is_platform_admin());

drop policy if exists "admin_select_invoices" on public.invoices;
create policy "admin_select_invoices" on public.invoices
  for select to authenticated using (public.is_platform_admin());

drop policy if exists "admin_update_invoices" on public.invoices;
create policy "admin_update_invoices" on public.invoices
  for update to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

drop policy if exists "admin_select_invoice_items" on public.invoice_items;
create policy "admin_select_invoice_items" on public.invoice_items
  for select to authenticated using (public.is_platform_admin());

drop policy if exists "admin_select_pesepay_tx" on public.workspace_pesepay_transactions;
create policy "admin_select_pesepay_tx" on public.workspace_pesepay_transactions
  for select to authenticated using (public.is_platform_admin());

drop policy if exists "admin_select_pesepay_wallets" on public.workspace_pesepay_wallets;
create policy "admin_select_pesepay_wallets" on public.workspace_pesepay_wallets
  for select to authenticated using (public.is_platform_admin());

drop policy if exists "admin_select_credit_accounts" on public.workspace_ai_credit_accounts;
create policy "admin_select_credit_accounts" on public.workspace_ai_credit_accounts
  for select to authenticated using (public.is_platform_admin());

drop policy if exists "admin_select_credit_tx" on public.workspace_ai_credit_transactions;
create policy "admin_select_credit_tx" on public.workspace_ai_credit_transactions
  for select to authenticated using (public.is_platform_admin());

drop policy if exists "admin_select_workspace_members" on public.workspace_members;
create policy "admin_select_workspace_members" on public.workspace_members
  for select to authenticated using (public.is_platform_admin());

drop policy if exists "admin_update_workspace_members" on public.workspace_members;
create policy "admin_update_workspace_members" on public.workspace_members
  for update to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

drop policy if exists "admin_delete_workspace_members" on public.workspace_members;
create policy "admin_delete_workspace_members" on public.workspace_members
  for delete to authenticated using (public.is_platform_admin());

drop policy if exists "admin_delete_workspaces" on public.workspaces;
create policy "admin_delete_workspaces" on public.workspaces
  for delete to authenticated using (public.is_platform_admin());

drop policy if exists "admin_select_market_reviews" on public.market_reviews;
create policy "admin_select_market_reviews" on public.market_reviews
  for select to authenticated using (public.is_platform_admin());

alter table public.market_reviews
  add column if not exists is_hidden boolean not null default false;

drop policy if exists "admin_all_market_reviews" on public.market_reviews;
create policy "admin_all_market_reviews" on public.market_reviews
  for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

drop policy if exists "admin_select_listing_reviews" on public.marketplace_listing_reviews;
create policy "admin_select_listing_reviews" on public.marketplace_listing_reviews
  for select to authenticated using (public.is_platform_admin());

alter table public.marketplace_listing_reviews
  add column if not exists is_hidden boolean not null default false;

drop policy if exists "admin_all_listing_reviews" on public.marketplace_listing_reviews;
create policy "admin_all_listing_reviews" on public.marketplace_listing_reviews
  for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

drop policy if exists "admin_select_orders" on public.marketplace_orders;
create policy "admin_select_orders" on public.marketplace_orders
  for select to authenticated using (public.is_platform_admin());

drop policy if exists "admin_update_orders" on public.marketplace_orders;
create policy "admin_update_orders" on public.marketplace_orders
  for update to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

drop policy if exists "admin_select_inquiries" on public.market_inquiries;
create policy "admin_select_inquiries" on public.market_inquiries
  for select to authenticated using (public.is_platform_admin());

drop policy if exists "admin_update_inquiries" on public.market_inquiries;
create policy "admin_update_inquiries" on public.market_inquiries
  for update to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

drop policy if exists "admin_select_survey_runs" on public.survey_runs;
create policy "admin_select_survey_runs" on public.survey_runs
  for select to authenticated using (public.is_platform_admin());

drop policy if exists "admin_update_survey_runs" on public.survey_runs;
create policy "admin_update_survey_runs" on public.survey_runs
  for update to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

drop policy if exists "admin_select_survey_targets" on public.survey_targets;
create policy "admin_select_survey_targets" on public.survey_targets
  for select to authenticated using (public.is_platform_admin());

drop policy if exists "admin_select_survey_deliverables" on public.survey_deliverables;
create policy "admin_select_survey_deliverables" on public.survey_deliverables
  for select to authenticated using (public.is_platform_admin());

drop policy if exists "admin_select_transport_bookings" on public.transport_bookings;
create policy "admin_select_transport_bookings" on public.transport_bookings
  for select to authenticated using (public.is_platform_admin());

drop policy if exists "admin_update_transport_bookings" on public.transport_bookings;
create policy "admin_update_transport_bookings" on public.transport_bookings
  for update to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

drop policy if exists "admin_select_booking_events" on public.transport_booking_events;
create policy "admin_select_booking_events" on public.transport_booking_events
  for select to authenticated using (public.is_platform_admin());

drop policy if exists "admin_select_notifications" on public.notifications;
create policy "admin_select_notifications" on public.notifications
  for select to authenticated using (public.is_platform_admin());

drop policy if exists "admin_select_rate_limits" on public.email_check_rate_limits;
create policy "admin_select_rate_limits" on public.email_check_rate_limits
  for select to authenticated using (public.is_platform_admin());

-- ── 4. Admin RPCs ──────────────────────────────────────────────────────────

-- Suspend / unsuspend a profile. The auth-level ban is done by the
-- admin-user-actions edge function; this keeps the visible flag in sync.
create or replace function public.admin_set_user_status(
  p_user_id uuid,
  p_status text,
  p_reason text default null
)
returns table(status text, suspended_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_target public.profiles%rowtype;
begin
  if not public.is_platform_admin() then
    raise exception 'Platform administrator access required';
  end if;
  if p_status not in ('active', 'suspended') then
    raise exception 'status must be active or suspended';
  end if;

  select * into v_target from public.profiles where id = p_user_id;
  if not found then
    raise exception 'User not found';
  end if;
  -- Never let a suspension lock out the admin team itself.
  if p_status = 'suspended' and v_target.is_platform_admin then
    raise exception 'Platform administrators cannot be suspended';
  end if;

  update public.profiles
  set status = p_status,
      suspended_at = case when p_status = 'suspended' then now() else null end,
      suspended_by = case when p_status = 'suspended' then auth.uid() else null end,
      suspension_reason = case when p_status = 'suspended' then p_reason else null end,
      updated_at = now()
  where id = p_user_id;

  insert into audit.activity_log (workspace_id, actor_user_id, entity_table, entity_id, action, details)
  values (
    v_target.default_workspace_id, auth.uid(), 'profiles', p_user_id,
    case when p_status = 'suspended' then 'admin_suspend_user' else 'admin_unsuspend_user' end,
    jsonb_build_object('reason', p_reason)
  );

  return query
    select p_status, case when p_status = 'suspended' then now() else null end;
end;
$$;

-- Delete a workspace outright (cascades to projects, members, invoices, …).
create or replace function public.admin_delete_workspace(p_workspace_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
begin
  if not public.is_platform_admin() then
    raise exception 'Platform administrator access required';
  end if;
  select name into v_name from public.workspaces where id = p_workspace_id;
  if not found then
    raise exception 'Workspace not found';
  end if;

  insert into audit.activity_log (workspace_id, actor_user_id, entity_table, entity_id, action, details)
  values (p_workspace_id, auth.uid(), 'workspaces', p_workspace_id, 'admin_delete_workspace',
          jsonb_build_object('name', v_name));

  delete from public.workspaces where id = p_workspace_id;
end;
$$;

-- Change a member's role. The workspace owner's role is immutable here —
-- ownership transfers go through the workspace settings flow.
create or replace function public.admin_set_workspace_member_role(
  p_member_id uuid,
  p_role public.workspace_member_role
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_member public.workspace_members%rowtype;
begin
  if not public.is_platform_admin() then
    raise exception 'Platform administrator access required';
  end if;
  select * into v_member from public.workspace_members where id = p_member_id;
  if not found then
    raise exception 'Membership not found';
  end if;
  if exists (select 1 from public.workspaces w where w.id = v_member.workspace_id and w.owner_user_id = v_member.user_id) then
    raise exception 'The workspace owner role cannot be changed from the admin panel';
  end if;

  update public.workspace_members
  set role = p_role, updated_at = now()
  where id = p_member_id;

  insert into audit.activity_log (workspace_id, actor_user_id, entity_table, entity_id, action, details)
  values (v_member.workspace_id, auth.uid(), 'workspace_members', p_member_id, 'admin_set_member_role',
          jsonb_build_object('role', p_role));
end;
$$;

-- Remove a member from a workspace (owner cannot be removed this way).
create or replace function public.admin_remove_workspace_member(p_member_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_member public.workspace_members%rowtype;
begin
  if not public.is_platform_admin() then
    raise exception 'Platform administrator access required';
  end if;
  select * into v_member from public.workspace_members where id = p_member_id;
  if not found then
    raise exception 'Membership not found';
  end if;
  if exists (select 1 from public.workspaces w where w.id = v_member.workspace_id and w.owner_user_id = v_member.user_id) then
    raise exception 'The workspace owner cannot be removed';
  end if;

  insert into audit.activity_log (workspace_id, actor_user_id, entity_table, entity_id, action, details)
  values (v_member.workspace_id, auth.uid(), 'workspace_members', p_member_id, 'admin_remove_member',
          jsonb_build_object('user_id', v_member.user_id, 'role', v_member.role));

  delete from public.workspace_members where id = p_member_id;
end;
$$;

-- Grant or revoke AI credits on a workspace. Positive delta grants, negative
-- revokes; the ledger entry always records the resulting balance.
create or replace function public.admin_adjust_workspace_credits(
  p_workspace_id uuid,
  p_delta bigint,
  p_reason text
)
returns table(transaction_id uuid, remaining_balance bigint)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_balance bigint;
  v_tx uuid;
  v_operation_id text := 'adjust:' || gen_random_uuid()::text;
begin
  if not public.is_platform_admin() then
    raise exception 'Platform administrator access required';
  end if;
  if p_delta = 0 then
    raise exception 'Adjustment must be a non-zero number of credits';
  end if;
  if p_reason is null or length(trim(p_reason)) < 3 then
    raise exception 'An adjustment needs a written reason';
  end if;
  if not exists (select 1 from public.workspaces where id = p_workspace_id) then
    raise exception 'Workspace not found';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('credits:' || p_workspace_id::text, 0));

  insert into public.workspace_ai_credit_accounts (workspace_id)
  values (p_workspace_id)
  on conflict (workspace_id) do nothing;

  select balance into v_balance
  from public.workspace_ai_credit_accounts
  where workspace_id = p_workspace_id
  for update;

  if v_balance + p_delta < 0 then
    raise exception 'Adjustment would take the workspace below zero credits (% available)', v_balance;
  end if;

  update public.workspace_ai_credit_accounts
  set balance = balance + p_delta, updated_at = now()
  where workspace_id = p_workspace_id
  returning balance into v_balance;

  insert into public.workspace_ai_credit_transactions (
    workspace_id, actor_user_id, kind, credits_delta, balance_after,
    operation_id, description
  ) values (
    p_workspace_id, auth.uid(), 'adjustment', p_delta, v_balance,
    v_operation_id, trim(p_reason)
  ) returning id into v_tx;

  insert into audit.activity_log (workspace_id, actor_user_id, entity_table, entity_id, action, details)
  values (p_workspace_id, auth.uid(), 'workspace_ai_credit_accounts', p_workspace_id,
          'admin_adjust_credits', jsonb_build_object('delta', p_delta, 'reason', p_reason));

  return query select v_tx, v_balance;
end;
$$;

-- Move an order's payment status (escrow-style states). Allowed values match
-- what the marketplace flows can produce plus admin resolutions.
create or replace function public.admin_set_order_payment_status(
  p_order_id uuid,
  p_status text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Platform administrator access required';
  end if;
  if p_status not in ('pending', 'paid', 'failed', 'refunded', 'cancelled', 'disputed') then
    raise exception 'Unknown order payment status: %', p_status;
  end if;
  if not exists (select 1 from public.marketplace_orders where id = p_order_id) then
    raise exception 'Order not found';
  end if;

  update public.marketplace_orders
  set payment_status = p_status, updated_at = now()
  where id = p_order_id;

  insert into audit.activity_log (actor_user_id, entity_table, entity_id, action, details)
  values (auth.uid(), 'marketplace_orders', p_order_id, 'admin_set_order_status',
          jsonb_build_object('payment_status', p_status));
end;
$$;

create or replace function public.admin_set_inquiry_status(
  p_inquiry_id uuid,
  p_status text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Platform administrator access required';
  end if;
  if p_status not in ('pending', 'accepted', 'declined', 'cancelled') then
    raise exception 'Unknown inquiry status: %', p_status;
  end if;

  update public.market_inquiries
  set status = p_status,
      responded_at = case when p_status in ('accepted', 'declined') then now() else responded_at end
  where id = p_inquiry_id;

  if not found then
    raise exception 'Inquiry not found';
  end if;
end;
$$;

-- Cancel a stuck/running EO survey and reverse the credits it consumed.
create or replace function public.admin_cancel_survey_run(
  p_run_id uuid,
  p_reason text
)
returns table(run_id uuid, new_status text, credits_reversed bigint)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_run public.survey_runs%rowtype;
  v_usage public.workspace_ai_credit_transactions%rowtype;
  v_reversed bigint := 0;
begin
  if not public.is_platform_admin() then
    raise exception 'Platform administrator access required';
  end if;
  if p_reason is null or length(trim(p_reason)) < 3 then
    raise exception 'A cancellation needs a written reason';
  end if;

  select * into v_run from public.survey_runs where id = p_run_id;
  if not found then
    raise exception 'Survey run not found';
  end if;
  if v_run.status in ('succeeded', 'cancelled') then
    raise exception 'Run is already %', v_run.status;
  end if;

  update public.survey_runs
  set status = 'cancelled',
      error_message = trim(p_reason),
      updated_at = now()
  where id = p_run_id;

  -- Refund the credits the run actually consumed, if any were spent yet.
  select * into v_usage
  from public.workspace_ai_credit_transactions
  where related_id = p_run_id and kind = 'usage'
  order by created_at desc
  limit 1;

  if found then
    perform public.reverse_workspace_ai_credits(v_run.workspace_id, v_usage.id, 'Survey run cancelled by admin: ' || trim(p_reason));
    v_reversed := -v_usage.credits_delta;
  end if;

  insert into audit.activity_log (workspace_id, actor_user_id, entity_table, entity_id, action, details)
  values (v_run.workspace_id, auth.uid(), 'survey_runs', p_run_id, 'admin_cancel_survey_run',
          jsonb_build_object('reason', p_reason, 'credits_reversed', v_reversed));

  return query select p_run_id, 'cancelled'::text, v_reversed;
end;
$$;

-- Cancel a transport booking and release its capacity.
create or replace function public.admin_cancel_transport_booking(
  p_booking_id uuid,
  p_reason text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_workspace uuid;
begin
  if not public.is_platform_admin() then
    raise exception 'Platform administrator access required';
  end if;

  select workspace_id into v_workspace from public.transport_bookings where id = p_booking_id;
  if not found then
    raise exception 'Booking not found';
  end if;

  update public.transport_bookings
  set status = 'cancelled',
      cancel_reason = p_reason,
      capacity_released_at = coalesce(capacity_released_at, now()),
      updated_at = now()
  where id = p_booking_id
    and status not in ('delivered', 'cancelled');

  insert into audit.activity_log (workspace_id, actor_user_id, entity_table, entity_id, action, details)
  values (v_workspace, auth.uid(), 'transport_bookings', p_booking_id, 'admin_cancel_booking',
          jsonb_build_object('reason', p_reason));
end;
$$;

-- Broadcast a notification to every active user (attached to a workspace they
-- belong to, since notifications.workspace_id is NOT NULL).
create or replace function public.admin_broadcast_notification(
  p_title text,
  p_body text,
  p_link text default null
)
returns table(notification_id uuid, user_id uuid)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Platform administrator access required';
  end if;
  if p_title is null or length(trim(p_title)) = 0 then
    raise exception 'A broadcast needs a title';
  end if;

  insert into audit.activity_log (actor_user_id, entity_table, action, details)
  values (auth.uid(), 'notifications', 'admin_broadcast',
          jsonb_build_object('title', p_title, 'link', p_link));

  return query
  insert into public.notifications (workspace_id, user_id, title, body, metadata)
  select coalesce(p.default_workspace_id, m.workspace_id),
         p.id,
         trim(p_title),
         p_body,
         jsonb_build_object('broadcast', true, 'link', p_link)
  from public.profiles p
  left join lateral (
    select wm.workspace_id
    from public.workspace_members wm
    where wm.user_id = p.id and wm.status = 'active'
    order by wm.joined_at nulls last
    limit 1
  ) m on true
  where p.deleted_at is null
    and coalesce(p.default_workspace_id, m.workspace_id) is not null
  returning notifications.id, notifications.user_id;
end;
$$;

-- Upsert one platform setting (banner, maintenance_mode, feature_flags, …).
create or replace function public.admin_set_platform_setting(
  p_key text,
  p_value jsonb,
  p_description text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Platform administrator access required';
  end if;
  if p_key is null or length(trim(p_key)) = 0 then
    raise exception 'A setting key is required';
  end if;

  insert into public.platform_settings (key, value, description, updated_at, updated_by)
  values (trim(p_key), coalesce(p_value, '{}'::jsonb), p_description, now(), auth.uid())
  on conflict (key) do update
    set value = excluded.value,
        description = coalesce(excluded.description, platform_settings.description),
        updated_at = now(),
        updated_by = auth.uid();

  insert into audit.activity_log (actor_user_id, entity_table, entity_id, action, details)
  values (auth.uid(), 'platform_settings', trim(p_key), 'admin_set_platform_setting',
          jsonb_build_object('value', coalesce(p_value, '{}'::jsonb)));
end;
$$;

-- Row counters for the ops page (fixed allow-list, no dynamic SQL on user input).
create or replace function public.admin_platform_table_counts()
returns table(table_name text, row_count bigint)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Platform administrator access required';
  end if;

  return query
  select * from (
    select 'profiles'::text, count(*) from public.profiles
    union all select 'workspaces', count(*) from public.workspaces
    union all select 'workspace_members', count(*) from public.workspace_members
    union all select 'workspace_ai_credit_accounts', count(*) from public.workspace_ai_credit_accounts
    union all select 'workspace_ai_credit_transactions', count(*) from public.workspace_ai_credit_transactions
    union all select 'workspace_pesepay_transactions', count(*) from public.workspace_pesepay_transactions
    union all select 'invoices', count(*) from public.invoices
    union all select 'payments', count(*) from public.payments
    union all select 'marketplace_listings', count(*) from public.marketplace_listings
    union all select 'marketplace_orders', count(*) from public.marketplace_orders
    union all select 'market_reviews', count(*) from public.market_reviews
    union all select 'marketplace_listing_reviews', count(*) from public.marketplace_listing_reviews
    union all select 'market_inquiries', count(*) from public.market_inquiries
    union all select 'survey_runs', count(*) from public.survey_runs
    union all select 'transport_bookings', count(*) from public.transport_bookings
    union all select 'notifications', count(*) from public.notifications
    union all select 'academy_courses', count(*) from public.academy_courses
    union all select 'audit.activity_log', count(*) from audit.activity_log
  ) t;
end;
$$;

-- Generic admin audit write (platform-level actions have no workspace).
create or replace function public.admin_log_action(
  p_entity_table text,
  p_entity_id uuid,
  p_action text,
  p_details jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Platform administrator access required';
  end if;
  insert into audit.activity_log (actor_user_id, entity_table, entity_id, action, details)
  values (auth.uid(), p_entity_table, p_entity_id, p_action, coalesce(p_details, '{}'::jsonb));
end;
$$;

-- ── 5. Grants ──────────────────────────────────────────────────────────────
grant execute on function public.admin_set_user_status(uuid, text, text) to authenticated;
grant execute on function public.admin_delete_workspace(uuid) to authenticated;
grant execute on function public.admin_set_workspace_member_role(uuid, public.workspace_member_role) to authenticated;
grant execute on function public.admin_remove_workspace_member(uuid) to authenticated;
grant execute on function public.admin_adjust_workspace_credits(uuid, bigint, text) to authenticated;
grant execute on function public.admin_set_order_payment_status(uuid, text) to authenticated;
grant execute on function public.admin_set_inquiry_status(uuid, text) to authenticated;
grant execute on function public.admin_cancel_survey_run(uuid, text) to authenticated;
grant execute on function public.admin_cancel_transport_booking(uuid, text) to authenticated;
grant execute on function public.admin_broadcast_notification(text, text, text) to authenticated;
grant execute on function public.admin_set_platform_setting(text, jsonb, text) to authenticated;
grant execute on function public.admin_platform_table_counts() to authenticated;
grant execute on function public.admin_log_action(text, uuid, text, jsonb) to authenticated;
