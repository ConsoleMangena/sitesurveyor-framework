-- ── Workspace artifacts ──────────────────────────────────────
--
-- Fetched rasters used to live on whichever disk the engine happened to own:
-- the checkout on a desktop, a single Railway volume on the hosted side. That
-- made the volume the system of record. The database still held the survey, so
-- a lost volume left rows pointing at evidence nobody could produce — the one
-- failure a product whose promise is "prove the survey" cannot have.
--
-- It was also unscoped. The engine held one working directory and served it as
-- `/ws`, so the moment more than one person could sign in, every raster anyone
-- fetched was listable by everyone else.
--
-- So an artifact gets a row here and its bytes in Storage, keyed by workspace.
-- The engine's disk becomes a cache it may drop at will, and the Objects panel
-- reads rows rather than a directory listing.

create table if not exists public.workspace_artifacts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  bucket text not null default 'workspace-artifacts',
  -- The object key inside the bucket:
  --   {workspace_id}/{kind}/{site_slug}/{cache_key}/{filename}
  -- The workspace id comes first because the bucket's policy reads the path's
  -- first segment; the kind keeps raw inputs from survey outputs.
  path text not null,
  -- raw    — a fetched coverage (dem, landcover, optical, alos, rain_YYYYMM)
  -- output — something the engine produced (dossier, stats, PMTiles, report)
  -- deliverable — a survey run's published file, mirrored from survey_runs
  kind text not null check (kind in ('raw', 'output', 'deliverable')),
  site_slug text,
  cache_key text,
  bytes bigint not null default 0,
  content_type text,
  -- What produced it: the DE Africa coverage id and (for stamped coverages) the
  -- ISO datetime. This is the `.src` sidecar, in the row, so a cache hit can be
  -- told from a stale file without opening the file.
  coverage text,
  stamp text,
  checksum text,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (bucket, path)
);

create index if not exists workspace_artifacts_site_idx
  on public.workspace_artifacts (workspace_id, site_slug, cache_key);

create index if not exists workspace_artifacts_recent_idx
  on public.workspace_artifacts (workspace_id, created_at desc);

alter table public.workspace_artifacts enable row level security;

drop policy if exists "workspace_artifacts_select_member" on public.workspace_artifacts;
create policy "workspace_artifacts_select_member"
  on public.workspace_artifacts for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

-- No insert/update/delete policies: the engine writes with the service-role key,
-- which bypasses RLS. A browser that could write this table could claim bytes it
-- never stored, so the table is read-only to members on purpose.

-- ── The bucket ───────────────────────────────────────────────
insert into storage.buckets (id, name, public)
values ('workspace-artifacts', 'workspace-artifacts', false)
on conflict (id) do update set public = false;

-- Private, and readable by a workspace's members through the first path segment
-- — the same convention `survey-deliverables` uses. Download URLs are signed;
-- nothing here is public.
drop policy if exists "workspace_artifacts_member_read" on storage.objects;
create policy "workspace_artifacts_member_read"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'workspace-artifacts'
    and public.is_workspace_member(public.path_first_segment_uuid(name))
  );

comment on table public.workspace_artifacts is
  'Bytes live in Storage under {workspace_id}/…; this table is the index, the provenance and the ownership.';
