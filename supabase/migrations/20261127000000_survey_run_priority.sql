-- Queue fairness: a priority column on survey_runs and priority-first claiming.
--
-- The claim was pure FIFO (`order by created_at`), so one large AOI could starve
-- every smaller job behind it. Higher priority claims first; ties stay FIFO, so
-- same-priority jobs are still served in the order they were queued.

alter table public.survey_runs
  add column if not exists priority integer not null default 0
  check (priority >= -100 and priority <= 100);

comment on column public.survey_runs.priority is
  'Claim priority for claim_next_survey_run: higher claims first, ties broken by created_at (FIFO). 0 is normal; the satellite-survey edge function accepts -100..100 from the caller.';

create or replace function public.claim_next_survey_run(p_worker_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_run public.survey_runs%rowtype;
  v_claimed jsonb;
begin
  if p_worker_id is null or length(p_worker_id) > 160 then
    raise exception 'A worker id of at most 160 characters is required';
  end if;

  select * into v_run
  from public.survey_runs
  where (
      status = 'queued'
      or (
        status in ('acquiring', 'surveying', 'publishing')
        and claimed_at < now() - interval '1 hour'
      )
    )
  order by priority desc, created_at asc
  for update skip locked
  limit 1;

  if not found then
    return null;
  end if;

  update public.survey_runs
  set status = 'acquiring',
      stage = 'Claimed by worker',
      progress = 0,
      worker_id = p_worker_id,
      claimed_at = now(),
      error_message = null
  where id = v_run.id;

  select to_jsonb(r) into v_claimed from public.survey_runs r where r.id = v_run.id;
  return v_claimed;
end;
$$;
