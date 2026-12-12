-- Earth Observation engine v3: run-shaping inputs + the field-outcome ledger.
--
-- survey_runs gains:
--   weights      — {category: {layer: weight}} the caller tuned (sandbox weight
--                  lab, presets). Empty means the engine's calibrated defaults.
--                  The worker validates every layer name against its registry
--                  before scoring; an unknown layer fails the run loudly
--                  rather than being silently ignored.
--   constraints  — {category: [constraint names]} hard exclusions (open water,
--                  floodway, ...) applied on top of the weights.
--   aoi_polygon  — optional WGS84 ring [[lon, lat], ...]; scores and ranked
--                  targets are masked to the ring, the grid covers its bbox.
--
-- eo_outcomes is the validation ledger: one row per field-verified outcome
-- (borehole yield, assay, soil test, construction result, crop result)
-- recorded against a screening prediction. This is the calibration loop --
-- aggregated hit-rates per category are what eventually let a score carry a
-- measured accuracy instead of a heuristic weight. Rows are immutable by
-- policy design (no UPDATE/DELETE for members); a wrong row is corrected by
-- recording a superseding outcome, which keeps the audit trail intact.

alter table public.survey_runs
  add column if not exists weights jsonb not null default '{}'::jsonb,
  add column if not exists constraints jsonb not null default '{}'::jsonb,
  add column if not exists aoi_polygon jsonb;

comment on column public.survey_runs.weights is 'Caller-tuned overlay weights {category: {layer: weight}}; {} = engine defaults.';
comment on column public.survey_runs.constraints is 'Hard exclusion constraints {category: [names]}; {} = none.';
comment on column public.survey_runs.aoi_polygon is 'Optional WGS84 AOI ring [[lon,lat],...]; scores masked to the ring.';

create table if not exists public.eo_outcomes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  survey_run_id uuid references public.survey_runs (id) on delete set null,
  created_by uuid references auth.users (id) on delete set null,
  category text not null check (category in ('water', 'minerals', 'soil', 'hazard')),
  kind text not null default 'field_outcome',
  latitude numeric(9, 6) not null check (latitude between -90 and 90),
  longitude numeric(9, 6) not null check (longitude between -180 and 180),
  observed boolean not null,
  predicted_positive boolean,
  predicted jsonb,
  source text not null default 'field',
  notes text,
  created_at timestamptz not null default now()
);

create index if not exists eo_outcomes_workspace_category_idx
  on public.eo_outcomes (workspace_id, category, created_at desc);
create index if not exists eo_outcomes_run_idx
  on public.eo_outcomes (survey_run_id);

comment on column public.eo_outcomes.observed is 'Field-verified result: true = the predicted feature/outcome was encountered.';
comment on column public.eo_outcomes.predicted_positive is 'Whether the screening prediction at this point was positive (a ranked candidate hit); null when unrecorded.';

alter table public.eo_outcomes enable row level security;

create policy eo_outcomes_select_member
  on public.eo_outcomes for select to authenticated
  using (
    exists (
      select 1 from public.workspace_members wm
      where wm.workspace_id = eo_outcomes.workspace_id
        and wm.user_id = auth.uid()
        and wm.status = 'active'
    )
  );

create policy eo_outcomes_insert_member
  on public.eo_outcomes for insert to authenticated
  with check (
    created_by = auth.uid()
    and exists (
      select 1 from public.workspace_members wm
      where wm.workspace_id = eo_outcomes.workspace_id
        and wm.user_id = auth.uid()
        and wm.status = 'active'
    )
  );
