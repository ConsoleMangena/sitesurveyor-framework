-- Earth Observation is free.
--
-- A survey used to be priced from its survey type and the ground it covered, and that
-- price was debited from the workspace's credit pool before the run was queued. Analysis
-- is now included: nothing is quoted, nothing is charged, nothing is refunded. This
-- migration removes the objects that did the charging, and rewrites the functions that
-- charged or refunded as a side effect of queueing, failing and cancelling a run.
--
-- What stays: `survey_surface_area_km2`, which is a measurement rather than a price, and
-- the generic AI credit ledger (`workspace_ai_credit_accounts`, `billing_operation_rates`,
-- `refund_workspace_ai_credits`), because the assistant still draws on credits.
--
-- The `quoted_credits` and `credit_quote` columns on `survey_runs` are left in place and
-- are no longer written: they are the historical record of what older runs cost, and
-- deleting them would rewrite invoices that were really issued.
--
-- The `credit_budget` key in `workspace_settings.settings` is left behind by the same
-- reasoning -- nothing reads it any more, and dropping keys from a settings document is
-- a data migration with no benefit here.

-- ── The rate card, and the two RPCs that read it ──
--
-- Dropped rather than emptied: a rate card that no longer prices anything is a table an
-- operator can edit to no effect, which is worse than no table at all.

drop function if exists public.admin_update_survey_credit_rate(
  text, text, bigint, numeric, bigint, numeric, boolean
);

drop function if exists public.charge_satellite_survey(
  uuid, uuid, text, text, text[], numeric, numeric
);

drop function if exists public.price_satellite_survey(text[], numeric, numeric);

drop table if exists public.survey_credit_rates;

-- The survey operation leaves the ledger. Nothing spends it any more, so keeping it
-- registered only invites a caller to think surveys still cost something.
delete from public.billing_operation_rates where operation = 'satellite.survey';

comment on column public.survey_runs.quoted_credits is
  'Credits charged for this run before Earth Observation was made free. No longer written: surveys cost nothing.';
comment on column public.survey_runs.credit_quote is
  'The price breakdown a run was charged before Earth Observation was made free. No longer written.';

-- ── The admin pricing editor stops reporting a rate card ──
--
-- Same function, minus the `surveys` key: the pricing tab now describes packages and AI
-- operations only.

create or replace function public.admin_get_pricing_configuration()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Platform administrator access required';
  end if;
  return jsonb_build_object(
    'packages', coalesce((select jsonb_agg(to_jsonb(p) order by p.sort_order, p.id)
      from public.billing_packages p), '[]'::jsonb),
    'operations', coalesce((select jsonb_agg(to_jsonb(o) order by o.operation)
      from public.billing_operation_rates o), '[]'::jsonb)
  );
end;
$$;

comment on table public.billing_packages is
  'AI credit and storage packages. Members read active packages; platform admins update configuration through admin_update_billing_package.';
comment on table public.billing_operation_rates is
  'Credit rate per AI operation. Earth Observation surveys are not billed and have no entry here.';

-- ── A recurring survey's successor is queued, not sold ──
--
-- The body is the previous version with the charge removed: the successor copies the
-- original's specification and nothing else changes, including the one-successor-ever
-- rule and the batch id.

create or replace function public.queue_recurring_successor(p_run_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_run public.survey_runs%rowtype;
  v_new_id uuid := gen_random_uuid();
begin
  select * into v_run from public.survey_runs where id = p_run_id;
  if not found then
    raise exception 'Survey run % does not exist', p_run_id;
  end if;

  if v_run.recurrence = 'none' or v_run.status <> 'succeeded' then
    return null;
  end if;

  -- One successor per run, ever.
  if exists (select 1 from public.survey_runs where successor_of = p_run_id) then
    return null;
  end if;

  insert into public.survey_runs (
    id, workspace_id, created_by, project_id, job_id,
    status, stage, latitude, longitude, half_deg, categories,
    client_name, address, data_sources, composite, estimated_minutes, priority,
    surface_area_km2,
    batch_id, recurrence, successor_of
  )
  values (
    v_new_id, v_run.workspace_id, v_run.created_by, v_run.project_id, v_run.job_id,
    'queued', 'Queued for a survey worker', v_run.latitude, v_run.longitude, v_run.half_deg, v_run.categories,
    v_run.client_name, v_run.address, v_run.data_sources, v_run.composite, v_run.estimated_minutes, v_run.priority,
    v_run.surface_area_km2,
    coalesce(v_run.batch_id, v_run.id), v_run.recurrence, v_run.id
  );

  return v_new_id;
end;
$$;

comment on function public.queue_recurring_successor(uuid) is
  'Queues the next occurrence of a succeeded recurring survey run. Free, like the run that spawned it. Idempotent via successor_of.';

-- ── A failed run refunds nothing, because nothing was paid ──
--
-- The claim check comes first and is unchanged: a stale failure must never demote a run
-- another worker owns. Only the refund block goes.

create or replace function public.fail_survey_run(
  p_run_id uuid,
  p_worker_id text,
  p_error text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_run public.survey_runs%rowtype;
begin
  select * into v_run from public.survey_runs
  where id = p_run_id
  for update;
  if not found
    or v_run.worker_id is null
    or v_run.worker_id is distinct from p_worker_id
    or v_run.status not in ('acquiring', 'surveying', 'publishing') then
    raise exception 'Stale survey worker claim for run %', p_run_id
      using errcode = '42501';
  end if;

  update public.survey_runs
  set status = 'failed',
      stage = 'Failed',
      error_message = coalesce(nullif(btrim(p_error), ''), 'The survey stopped without a result.'),
      completed_at = now()
  where id = p_run_id;
end;
$$;

-- ── Cancelling a queued run refunds nothing either ──

create or replace function public.cancel_survey_run(p_run_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_run public.survey_runs%rowtype;
begin
  select * into v_run from public.survey_runs where id = p_run_id;
  if not found then
    raise exception 'Survey run % does not exist', p_run_id;
  end if;

  -- Whoever started the survey may call it back, and so may an owner or admin, who runs
  -- it on the workspace's behalf. Requiring a role here would strand a member's own
  -- queued job in the one state where it is still cheap to stop.
  if not exists (
    select 1 from public.workspace_members wm
    where wm.workspace_id = v_run.workspace_id
      and wm.user_id = auth.uid()
      and wm.status = 'active'
      and (wm.role in ('owner', 'admin') or v_run.created_by = auth.uid())
  ) then
    raise exception 'Only the person who started a survey, or a workspace owner or admin, can cancel it'
      using errcode = '42501';
  end if;

  if v_run.status <> 'queued' then
    raise exception 'This survey has already started, so it cannot be cancelled';
  end if;

  update public.survey_runs
  set status = 'cancelled',
      stage = 'Cancelled before it started',
      completed_at = now()
  where id = p_run_id;
end;
$$;

revoke all on function public.cancel_survey_run(uuid) from public;
grant execute on function public.cancel_survey_run(uuid) to authenticated;

-- ── The admin cancellation stops refunding ──
--
-- It returned `credits_reversed`, which is now always zero, so the column goes with the
-- refund. The return type changes, which is why the function is dropped rather than
-- replaced. The written reason and the audit row stay: they are how an operator accounts
-- for stopping someone else's run.

drop function if exists public.admin_cancel_survey_run(uuid, text);

create or replace function public.admin_cancel_survey_run(
  p_run_id uuid,
  p_reason text
)
returns table(run_id uuid, new_status text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_run public.survey_runs%rowtype;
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

  insert into audit.activity_log (workspace_id, actor_user_id, entity_table, entity_id, action, details)
  values (v_run.workspace_id, auth.uid(), 'survey_runs', p_run_id, 'admin_cancel_survey_run',
          jsonb_build_object('reason', p_reason));

  return query select p_run_id, 'cancelled'::text;
end;
$$;

revoke all on function public.admin_cancel_survey_run(uuid, text) from public;
grant execute on function public.admin_cancel_survey_run(uuid, text) to authenticated;
