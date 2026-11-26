-- Per-workspace "Getting started" checklist state for the Home dashboard.
--
-- Step completion is primarily computed from real workspace data on the
-- client (projects, assets, quotes, surveys, credits, members); this table
-- stores the user's manual check-offs on top of that, plus a dismissed flag
-- so the card can be hidden for good. Members of the workspace can read and
-- write their own row — same pattern as workspace_settings.

create table if not exists public.workspace_onboarding (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  completed_steps jsonb not null default '[]'::jsonb,
  dismissed boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.workspace_onboarding enable row level security;

create policy "workspace_onboarding_select_member"
  on public.workspace_onboarding for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

create policy "workspace_onboarding_insert_member"
  on public.workspace_onboarding for insert
  to authenticated
  with check (public.is_workspace_member(workspace_id));

create policy "workspace_onboarding_update_member"
  on public.workspace_onboarding for update
  to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));

grant select, insert, update on public.workspace_onboarding to authenticated;

create trigger set_updated_at_workspace_onboarding
  before update on public.workspace_onboarding
  for each row execute function public.set_updated_at();

comment on table public.workspace_onboarding is 'Home "Getting started" checklist: manual step check-offs + dismissed flag. Completion is also derived live from workspace data.';
