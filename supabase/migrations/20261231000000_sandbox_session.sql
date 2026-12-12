-- Sandbox session snapshot attached to a promoted Earth Observation run.
--
-- When a sandbox session is promoted to a guided project run, the session
-- that produced the exploration (AOI, data sources, composite, polygon,
-- layer styles, uploaded vectors) travels on the run row so the record
-- shows exactly how the sandbox was set up. The worker also copies it
-- into result.sandbox_session for the report.
alter table public.survey_runs
  add column if not exists sandbox_session jsonb;

comment on column public.survey_runs.sandbox_session is
  'Sandbox session snapshot from promote-to-project (AOI/sources/polygon/styles/vectors); null for form-created runs.';
