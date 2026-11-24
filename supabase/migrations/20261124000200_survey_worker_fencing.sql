-- Fence survey mutations by the claim token stored on the run.
--
-- A timed-out worker may still be running when its row is reclaimed. A run id alone
-- cannot distinguish that worker from the new owner, so every worker mutation now
-- requires both the matching worker_id and an active working status. Publish locks the
-- row before replacing children; failure checks ownership before changing state or
-- attempting a refund. Old unfenced signatures are removed so they cannot be called
-- through PostgREST after this migration.

create or replace function public.update_survey_run_progress(
  p_run_id uuid,
  p_worker_id text,
  p_stage text,
  p_progress integer,
  p_status text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_run public.survey_runs%rowtype;
begin
  if p_progress is null or p_progress < 0 or p_progress > 100 then
    raise exception 'Survey progress must be between 0 and 100';
  end if;
  if p_status is not null
    and p_status not in ('acquiring', 'surveying', 'publishing') then
    raise exception 'A progress write may only move a run between working states';
  end if;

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
  set stage = coalesce(nullif(btrim(p_stage), ''), stage),
      progress = greatest(progress, p_progress),
      status = coalesce(p_status, status),
      claimed_at = now()
  where id = p_run_id;
end;
$$;

create or replace function public.publish_survey_run(
  p_run_id uuid,
  p_worker_id text,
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

  -- Hold this lock through child replacement and the terminal update so a concurrent
  -- claim cannot interleave with publication.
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

  -- Delete-then-insert rather than upsert so a republish is idempotent: a reclaimed job
  -- writes its own targets again, and stale ranks from the interrupted attempt would
  -- otherwise sit alongside the new ones and show a crew the same borehole twice.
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
end;
$$;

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
  -- Check the claim before either the state change or the refund. A stale failure
  -- must never refund or demote the run currently owned by another worker.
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

  -- `refund_workspace_ai_credits` is idempotent on the operation id, which is the run
  -- id. Keep refund failure non-fatal so a ledger problem cannot strand the run.
  begin
    perform public.refund_workspace_ai_credits(
      v_run.workspace_id,
      v_run.created_by,
      p_run_id::text,
      'Satellite survey failed'
    );
  exception when others then
    raise warning 'Survey % failed but its credits were not refunded: %', p_run_id, sqlerrm;
  end;
end;
$$;

-- PostgreSQL overloads are separate callable functions. Remove the old run-id-only
-- interfaces rather than leaving a privileged bypass to the new fencing rules.
drop function if exists public.update_survey_run_progress(uuid, text, integer, text);
drop function if exists public.publish_survey_run(uuid, jsonb, jsonb, jsonb);
drop function if exists public.fail_survey_run(uuid, text);

revoke all on function public.update_survey_run_progress(uuid, text, text, integer, text) from public;
revoke all on function public.publish_survey_run(uuid, text, jsonb, jsonb, jsonb) from public;
revoke all on function public.fail_survey_run(uuid, text, text) from public;
revoke all on function public.update_survey_run_progress(uuid, text, text, integer, text) from anon;
revoke all on function public.publish_survey_run(uuid, text, jsonb, jsonb, jsonb) from anon;
revoke all on function public.fail_survey_run(uuid, text, text) from anon;
revoke all on function public.update_survey_run_progress(uuid, text, text, integer, text) from authenticated;
revoke all on function public.publish_survey_run(uuid, text, jsonb, jsonb, jsonb) from authenticated;
revoke all on function public.fail_survey_run(uuid, text, text) from authenticated;
grant execute on function public.update_survey_run_progress(uuid, text, text, integer, text) to service_role;
grant execute on function public.publish_survey_run(uuid, text, jsonb, jsonb, jsonb) to service_role;
grant execute on function public.fail_survey_run(uuid, text, text) to service_role;
