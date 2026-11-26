-- Earth Observation engine v2: run logs, public share links, ground truth,
-- plus the workspace-level credit budget / webhook settings keys.
--
-- survey_runs gains:
--   logs         — jsonb array of "stage | message" lines the edge function
--                  appends while queueing/charging, for the run history view.
--   share_token  — random token; when set, anyone with the token can read that
--                  one run through the public /survey/:token page (RLS policy
--                  below). Null means private.
--   ground_truth — jsonb array of { lng, lat, category, label? } points uploaded
--                  from the field; the report renders a confusion matrix
--                  against the run's detected targets.
--
-- workspace_settings.settings (jsonb) gains two optional keys:
--   credit_budget — monthly credit cap; the satellite-survey edge function
--                   refuses to queue a run whose quote would exceed it and
--                   pauses recurring surveys with a notification instead.
--   webhook_url   — https URL called (via pg_net trigger) whenever a run's
--                   status changes, e.g. queued -> succeeded.

alter table public.survey_runs
  add column if not exists logs jsonb not null default '[]'::jsonb,
  add column if not exists share_token text unique,
  add column if not exists ground_truth jsonb not null default '[]'::jsonb;

comment on column public.survey_runs.logs is 'Ordered worker/queue log lines (strings) for the run history view and retry.';
comment on column public.survey_runs.share_token is 'Public share token; when set, anon may read this run (see policy survey_runs_select_shared).';
comment on column public.survey_runs.ground_truth is 'Field ground-truth points: [{ lng, lat, category, label? }] used for the report confusion matrix.';

-- Public read of shared runs only. Member policies already cover workspace reads.
create policy "survey_runs_select_shared"
  on public.survey_runs
  for select
  to anon, authenticated
  using (share_token is not null);

grant select on public.survey_runs to anon;

-- The shared run's targets and deliverable kinds are readable anonymously too,
-- but only for runs that carry a share token.
create policy "survey_targets_select_shared"
  on public.survey_targets
  for select
  to anon, authenticated
  using (
    exists (
      select 1 from public.survey_runs r
      where r.id = survey_targets.run_id and r.share_token is not null
    )
  );

create policy "survey_deliverables_select_shared"
  on public.survey_deliverables
  for select
  to anon, authenticated
  using (
    exists (
      select 1 from public.survey_runs r
      where r.id = survey_deliverables.run_id and r.share_token is not null
    )
  );

grant select on public.survey_targets to anon;
grant select on public.survey_deliverables to anon;

-- Webhook on run status change. pg_net may be unavailable on some plans; the
-- trigger is only created when it is, and silently skipped otherwise.
do $$
begin
  create extension if not exists pg_net with schema extensions;
exception when others then
  raise notice 'pg_net unavailable, survey webhook trigger not created: %', sqlerrm;
  return;
end $$;

do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_net') then
    raise notice 'pg_net not installed; survey webhook trigger not created';
    return;
  end if;

  create or replace function public.notify_survey_run_webhook()
  returns trigger
  language plpgsql
  security definer
  set search_path = public
  as $fn$
  declare
    v_url text;
  begin
    if tg_op = 'UPDATE' and new.status is distinct from old.status then
      select ws.settings ->> 'webhook_url'
        into v_url
      from public.workspace_settings ws
      where ws.workspace_id = new.workspace_id;

      if v_url is not null and v_url <> '' and v_url like 'https://%' then
        perform net.http_post(
          url := v_url,
          headers := jsonb_build_object('Content-Type', 'application/json'),
          body := jsonb_build_object(
            'event', 'survey_run.status_changed',
            'run_id', new.id,
            'workspace_id', new.workspace_id,
            'status', new.status,
            'stage', new.stage,
            'progress', new.progress,
            'changed_at', now()
          )
        );
      end if;
    end if;
    return new;
  end;
  $fn$;

  drop trigger if exists survey_run_webhook on public.survey_runs;
  create trigger survey_run_webhook
    after update on public.survey_runs
    for each row execute function public.notify_survey_run_webhook();
end $$;
