-- Batch queues and recurring surveys for the Earth Observation engine.
--
-- survey_runs gains:
--   batch_id      — runs queued together in one submission share it, so a
--                   multi-AOI batch reads as one monitoring program, not N
--                   unrelated runs.
--   recurrence    — 'none' | 'weekly' | 'monthly'. When a recurring run is
--                   published, publish_survey_run queues the next occurrence
--                   automatically (charged like any other run).
--   successor_of  — links a recurring successor to the run that spawned it,
--                   which also makes the spawn idempotent.
--
-- The successor spawn happens inside publish_survey_run in its own exception
-- block: a monitoring chain must never be able to fail the publish of the run
-- that completed (e.g. when the workspace is out of credits, the chain simply
-- stops and the warning lands in the server log).

alter table public.survey_runs
  add column if not exists batch_id uuid,
  add column if not exists recurrence text not null default 'none'
    check (recurrence in ('none', 'weekly', 'monthly')),
  add column if not exists successor_of uuid references public.survey_runs(id) on delete set null;

create index if not exists idx_survey_runs_batch on public.survey_runs (batch_id) where batch_id is not null;

comment on column public.survey_runs.batch_id is 'Runs queued in one multi-AOI batch share this id.';
comment on column public.survey_runs.recurrence is 'How this run repeats: none, weekly or monthly. The next occurrence is queued when this one publishes.';
comment on column public.survey_runs.successor_of is 'For a recurring successor, the run whose completion queued it.';

-- Queues the next occurrence of a recurring run. Charges first (operation id
-- = the new run's id) and refunds if the insert fails, mirroring the edge
-- function; idempotent via successor_of. Returns the new run id, or null when
-- there is nothing to queue.
create or replace function public.queue_recurring_successor(p_run_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_run public.survey_runs%rowtype;
  v_new_id uuid := gen_random_uuid();
  v_charge record;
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

  -- The successor costs what the original cost: same categories, same extent.
  select * into v_charge from public.charge_satellite_survey(
    v_run.workspace_id,
    v_run.created_by,
    v_new_id::text,
    'Recurring satellite survey',
    v_run.categories,
    v_run.half_deg,
    v_run.latitude
  );

  insert into public.survey_runs (
    id, workspace_id, created_by, project_id, job_id,
    status, stage, latitude, longitude, half_deg, categories,
    client_name, address, data_sources, composite, estimated_minutes, priority,
    quoted_credits, surface_area_km2, credit_quote,
    batch_id, recurrence, successor_of
  )
  values (
    v_new_id, v_run.workspace_id, v_run.created_by, v_run.project_id, v_run.job_id,
    'queued', 'Queued for a survey worker', v_run.latitude, v_run.longitude, v_run.half_deg, v_run.categories,
    v_run.client_name, v_run.address, v_run.data_sources, v_run.composite, v_run.estimated_minutes, v_run.priority,
    v_charge.credits_charged, v_run.surface_area_km2, v_charge.quote,
    coalesce(v_run.batch_id, v_run.id), v_run.recurrence, v_run.id
  );

  return v_new_id;
end;
$$;

-- publish_survey_run gains the recurrence spawn after the success write. The
-- body below is the 20261106150000 version plus that block; the whole publish
-- still rolls back as a unit if any of its own writes fail.
create or replace function public.publish_survey_run(
  p_run_id uuid,
  p_result jsonb,
  p_targets jsonb,
  p_deliverables jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_run public.survey_runs%rowtype;
begin
  if p_result is null then
    raise exception 'A completed survey must publish a result';
  end if;

  select * into v_run from public.survey_runs where id = p_run_id;
  if not found then
    raise exception 'Survey run % does not exist', p_run_id;
  end if;

  delete from public.survey_targets where run_id = p_run_id;
  delete from public.survey_deliverables where run_id = p_run_id;

  insert into public.survey_targets (
    run_id, workspace_id, category, rank, latitude, longitude,
    score, distance_km, readout, payload
  )
  select
    p_run_id,
    v_run.workspace_id,
    t->>'category',
    (t->>'rank')::integer,
    (t->>'latitude')::numeric,
    (t->>'longitude')::numeric,
    (t->>'score')::numeric,
    (t->>'distance_km')::numeric,
    nullif(t->>'readout', ''),
    coalesce(t->'payload', '{}'::jsonb)
  from jsonb_array_elements(coalesce(p_targets, '[]'::jsonb)) as t
  where t->>'category' in ('water','minerals','soil_land','hazard_safety')
    and (t->>'rank')::integer > 0
    and t ? 'latitude'
    and t ? 'longitude';

  insert into public.survey_deliverables (
    run_id, workspace_id, kind, storage_path, content_type, size_bytes
  )
  select
    p_run_id,
    v_run.workspace_id,
    d->>'kind',
    d->>'storage_path',
    coalesce(d->>'content_type', 'application/octet-stream'),
    (d->>'size_bytes')::numeric
  from jsonb_array_elements(coalesce(p_deliverables, '[]'::jsonb)) as d
  where coalesce(d->>'kind', '') <> ''
    and coalesce(d->>'storage_path', '') <> '';

  update public.survey_runs
  set status = 'succeeded',
      stage = 'Complete',
      progress = 100,
      result = p_result,
      error_message = null,
      completed_at = now()
  where id = p_run_id;

  -- Recurring surveys: queue the next occurrence now. Its own failure (out of
  -- credits, insert error) must not fail this publish, so it sits in a nested
  -- block and only raises a warning.
  if v_run.recurrence <> 'none' then
    begin
      perform public.queue_recurring_successor(p_run_id);
    exception when others then
      raise warning 'Recurring successor for survey % was not queued: %', p_run_id, sqlerrm;
    end;
  end if;
end;
$$;

comment on function public.queue_recurring_successor(uuid) is 'Queues (and charges) the next occurrence of a succeeded recurring survey run. Idempotent via successor_of.';
