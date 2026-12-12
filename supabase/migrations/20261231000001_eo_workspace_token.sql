-- Per-workspace Digital Earth Africa token, set by the user in Settings.
--
-- The engine's DE Africa WCS key used to exist only as a server env var, so
-- a workspace could not run Earth Observation against its own sandbox
-- quota. The token now lives here: workspace owners/admins set it on the
-- Settings page, ordinary members cannot read it back, and the survey
-- worker (service role) reads it at claim time and applies it for that
-- run only -- it is never copied onto the run row.
create table if not exists public.workspace_eo_tokens (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  deafrica_token text not null,
  source text not null default 'settings_page',
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);

comment on table public.workspace_eo_tokens is
  'Per-workspace DE Africa sandbox token. Manager-readable only; the survey worker reads it via service role at claim time.';
comment on column public.workspace_eo_tokens.deafrica_token is
  'Digital Earth Africa (DEAFRICA_SANDBOX_API_KEY equivalent) for this workspace''s EO runs.';

alter table public.workspace_eo_tokens enable row level security;

create policy workspace_eo_tokens_select_manager
  on public.workspace_eo_tokens for select to authenticated
  using (public.can_manage_workspace(workspace_id));

create policy workspace_eo_tokens_insert_manager
  on public.workspace_eo_tokens for insert to authenticated
  with check (
    updated_by = auth.uid()
    and public.can_manage_workspace(workspace_id)
  );

create policy workspace_eo_tokens_update_manager
  on public.workspace_eo_tokens for update to authenticated
  using (public.can_manage_workspace(workspace_id))
  with check (public.can_manage_workspace(workspace_id));

create policy workspace_eo_tokens_delete_manager
  on public.workspace_eo_tokens for delete to authenticated
  using (public.can_manage_workspace(workspace_id));
