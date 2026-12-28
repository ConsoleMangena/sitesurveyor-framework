-- ── Workspace storage quota: cover every workspace-owned bucket ─────────────
--
-- The quota previously counted only `workspace-private` and `workspace-public`.
-- Four more buckets hold workspace-owned bytes under the same path convention:
--
--   bucket                path shape                                    writer
--   ────────────────────  ────────────────────────────────────────────  ──────────────
--   workspace-private     {workspace_id}/{ts}-{rand}-{filename}         members
--   workspace-public      {workspace_id}/{ts}-{rand}-{filename}         members
--   portfolio-media       {workspace_id}/{kind}-{ts}.jpg                members
--   asset-media           {workspace_id}/photo-{ts}-{rand}.jpg          members
--   survey-deliverables   {workspace_id}/{run_id}/{filename}            worker (service role)
--   workspace-artifacts   {workspace_id}/{kind}/{site}/{cache}/{file}   engine + members
--
-- Attribution intentionally follows the same UUID parser the RLS policies use
-- (`public.path_first_segment_uuid`), which accepts case-insensitive and
-- bare-UUID first segments. Objects whose first segment is not a UUID return
-- null from that function and match no workspace: they are deliberately
-- excluded from both usage accounting and enforcement, charged to no one.
-- Because attribution follows the RLS parser rather than the old case-sensitive
-- `LIKE '<uuid>/%'` prefix match, usage can change for legacy objects whose
-- names the parser accepts (uppercase or mixed-case UUID forms) but the old
-- case-sensitive LIKE pattern would not have matched. PostgreSQL's ::uuid cast
-- also accepts uppercase and bare UUID strings, so the parser is not stricter
-- than a cast — the difference is versus the old LIKE-based matching.
--
-- The 500 MB base allowance plus active purchased add-ons
-- (`public.workspace_storage_limit_bytes`) is unchanged.
--
-- ── What this migration adds ────────────────────────────────────────────────
--
-- 1. Explicit storage.buckets rows for `workspace-private` and
--    `workspace-public`, which were previously created outside the migration
--    chain.
--
-- 2. ALL 21 storage.objects RLS policies for the six covered buckets are
--    declared here, drop/recreated with their exact definitions. This includes
--    the 13 policies originally created by earlier migrations (portfolio 4,
--    asset 4, survey-deliverables 2, workspace-artifacts 3) and the 8 new
--    workspace-private/workspace-public policies. Making every policy
--    declarative means an out-of-band broad policy that reuses a known name
--    (for example `portfolio_media_public_read` redefined as `using (true)`)
--    is replaced with the correct bucket-scoped definition rather than
--    surviving alongside it. Intentional omissions are preserved: there is no
--    member insert policy for survey-deliverables (the worker uploads with the
--    service role) and no member delete policy for workspace-artifacts (the
--    engine prunes with the service role).
--
-- 3. An expression index on (bucket_id, path_first_segment_uuid(name)) so the
--    quota SUM queries do not seq-scan every object in the table.
--
-- 4. The quota enforcement trigger moves from BEFORE to AFTER INSERT/UPDATE.
--    The AFTER design takes a transaction-scoped advisory lock keyed by
--    workspace id, then reads the post-write total (which includes the row
--    just written). Concurrent uploads to the same workspace serialize on the
--    lock: the second transaction waits for the first to commit or roll back
--    before reading its total, closing the race where two concurrent uploads
--    each saw the other's bytes as absent. This race closure depends on READ
--    COMMITTED isolation (the Supabase default): after acquiring the lock, the
--    second transaction's SUM query sees the first transaction's committed
--    rows. Under REPEATABLE READ or SERIALIZABLE the snapshot would predate
--    the lock wait and the closure would not hold. The trigger function is
--    VOLATILE (the plpgsql default) because it reads table data that changes
--    between calls; it must not be marked STABLE or IMMUTABLE.
--
--    INSERT ... ON CONFLICT DO UPDATE fires exactly one of AFTER INSERT or
--    AFTER UPDATE, so upserts are handled by the same code path as plain
--    writes.
--
--    An already-over-quota workspace can still SHRINK an object: the trigger
--    reconstructs the pre-write total (post-write minus new bytes plus old
--    bytes for same-workspace updates) and allows the write when the
--    post-write total is strictly less than the pre-write total, even if it
--    remains over the limit. Growth — or a same-size write — while over quota
--    is rejected.
--
--    The no-double-count guarantee applies to UPDATE-based moves, where a
--    single row's bucket_id or name changes and the trigger sees both old and
--    new. It does not apply to INSERT+DELETE moves done as two separate
--    statements: the INSERT is checked against the destination quota and the
--    DELETE fires no trigger (deletes are not in the trigger's event list),
--    so a client performing a move as INSERT-then-DELETE relies on the
--    destination check alone.

-- ── 0. Preflight guard: unknown policies on storage.objects ─────────────────
--
-- Every storage.objects RLS policy for the six covered buckets is declared in
-- this migration (21 policies). A broader out-of-band policy would not be
-- neutralized by adding permissive policies — PostgreSQL combines permissive
-- policies with OR. Before changing anything, inspect every storage.objects
-- policy and reject any name not in the explicit allowlist below. This catches
-- both bucket-specific dashboard policies and broad policies such as
-- `using (true)` that never name a bucket. A human must review and remediate
-- the unknown policy manually; this migration never drops unrecognized
-- policies.
--
-- Manual remediation when the guard fires:
--   1. Inspect the named policy in the Supabase dashboard or via
--      `select * from pg_policies where schemaname = 'storage' and tablename = 'objects';`
--   2. Determine whether it grants broader access than intended (for example
--      a `using (true)` policy, or one that omits the workspace-membership
--      check on writes).
--   3. Drop or narrow the policy manually, then re-run this migration.
do $$
declare
  v_policy record;
  v_known text[] := array[
    -- workspace-private (4)
    'workspace_private_member_select',
    'workspace_private_member_insert',
    'workspace_private_member_update',
    'workspace_private_member_delete',
    -- workspace-public (4)
    'workspace_public_read',
    'workspace_public_member_insert',
    'workspace_public_member_update',
    'workspace_public_member_delete',
    -- portfolio-media (4)
    'portfolio_media_public_read',
    'portfolio_media_member_insert',
    'portfolio_media_member_update',
    'portfolio_media_member_delete',
    -- asset-media (4)
    'asset_media_public_read',
    'asset_media_member_insert',
    'asset_media_member_update',
    'asset_media_member_delete',
    -- survey-deliverables (2): read + delete only; no member insert (worker
    -- uploads with the service role)
    'survey_deliverables_member_read',
    'survey_deliverables_member_delete',
    -- workspace-artifacts (3): read + insert + update; no member delete (the
    -- engine prunes with the service role)
    'workspace_artifacts_member_read',
    'workspace_artifacts_member_write',
    'workspace_artifacts_member_overwrite'
  ];
begin
  for v_policy in
    select policyname, qual, with_check
    from pg_policies
    where schemaname = 'storage'
      and tablename = 'objects'
      and not (policyname = any(v_known))
  loop
    raise exception using
      errcode = 'P0001',
      message = format(
        'Unrecognized storage.objects policy "%s". Manual review required before applying this migration. Policy qual: %s; with_check: %s. Drop or narrow this policy manually, then re-run the migration.',
        v_policy.policyname,
        coalesce(v_policy.qual, '(none)'),
        coalesce(v_policy.with_check, '(none)')
      );
  end loop;
end;
$$;

-- ── 1. Buckets ──────────────────────────────────────────────────────────────
--
-- Idempotent: on a fresh database these create the buckets; on the live
-- database they align the public flag with the intended visibility. The other
-- four covered buckets are created by their original migrations.
insert into storage.buckets (id, name, public)
values
  ('workspace-private', 'workspace-private', false),
  ('workspace-public', 'workspace-public', true)
on conflict (id) do update set public = excluded.public;

alter table storage.objects enable row level security;

-- ── 2. RLS policies: workspace-private (4) ──────────────────────────────────
--
-- Private bucket: only active members of the workspace named by the first
-- path segment can read or write. Anonymous users have no access at all.
drop policy if exists "workspace_private_member_select" on storage.objects;
create policy "workspace_private_member_select"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'workspace-private'
    and public.is_workspace_member(public.path_first_segment_uuid(name))
  );

drop policy if exists "workspace_private_member_insert" on storage.objects;
create policy "workspace_private_member_insert"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'workspace-private'
    and public.is_workspace_member(public.path_first_segment_uuid(name))
  );

drop policy if exists "workspace_private_member_update" on storage.objects;
create policy "workspace_private_member_update"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'workspace-private'
    and public.is_workspace_member(public.path_first_segment_uuid(name))
  )
  with check (
    bucket_id = 'workspace-private'
    and public.is_workspace_member(public.path_first_segment_uuid(name))
  );

drop policy if exists "workspace_private_member_delete" on storage.objects;
create policy "workspace_private_member_delete"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'workspace-private'
    and public.is_workspace_member(public.path_first_segment_uuid(name))
  );

-- ── 3. RLS policies: workspace-public (4) ───────────────────────────────────
--
-- Public bucket: anyone (anonymous or signed-in) can read. Only active
-- members of the workspace named by the first path segment can write.
drop policy if exists "workspace_public_read" on storage.objects;
create policy "workspace_public_read"
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = 'workspace-public');

drop policy if exists "workspace_public_member_insert" on storage.objects;
create policy "workspace_public_member_insert"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'workspace-public'
    and public.is_workspace_member(public.path_first_segment_uuid(name))
  );

drop policy if exists "workspace_public_member_update" on storage.objects;
create policy "workspace_public_member_update"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'workspace-public'
    and public.is_workspace_member(public.path_first_segment_uuid(name))
  )
  with check (
    bucket_id = 'workspace-public'
    and public.is_workspace_member(public.path_first_segment_uuid(name))
  );

drop policy if exists "workspace_public_member_delete" on storage.objects;
create policy "workspace_public_member_delete"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'workspace-public'
    and public.is_workspace_member(public.path_first_segment_uuid(name))
  );

-- ── 4. RLS policies: portfolio-media (4) ────────────────────────────────────
--
-- Definitions reproduced exactly from 20260824140000_portfolio_richer.sql.
-- Public read for anonymous market visitors; member-scoped writes.
drop policy if exists "portfolio_media_public_read" on storage.objects;
create policy "portfolio_media_public_read"
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = 'portfolio-media');

drop policy if exists "portfolio_media_member_insert" on storage.objects;
create policy "portfolio_media_member_insert"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'portfolio-media'
    and public.is_workspace_member(public.path_first_segment_uuid(name))
  );

drop policy if exists "portfolio_media_member_update" on storage.objects;
create policy "portfolio_media_member_update"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'portfolio-media'
    and public.is_workspace_member(public.path_first_segment_uuid(name))
  )
  with check (
    bucket_id = 'portfolio-media'
    and public.is_workspace_member(public.path_first_segment_uuid(name))
  );

drop policy if exists "portfolio_media_member_delete" on storage.objects;
create policy "portfolio_media_member_delete"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'portfolio-media'
    and public.is_workspace_member(public.path_first_segment_uuid(name))
  );

-- ── 5. RLS policies: asset-media (4) ────────────────────────────────────────
--
-- Definitions reproduced exactly from 20260922100000_asset_photos.sql.
drop policy if exists "asset_media_public_read" on storage.objects;
create policy "asset_media_public_read"
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = 'asset-media');

drop policy if exists "asset_media_member_insert" on storage.objects;
create policy "asset_media_member_insert"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'asset-media'
    and public.is_workspace_member(public.path_first_segment_uuid(name))
  );

drop policy if exists "asset_media_member_update" on storage.objects;
create policy "asset_media_member_update"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'asset-media'
    and public.is_workspace_member(public.path_first_segment_uuid(name))
  )
  with check (
    bucket_id = 'asset-media'
    and public.is_workspace_member(public.path_first_segment_uuid(name))
  );

drop policy if exists "asset_media_member_delete" on storage.objects;
create policy "asset_media_member_delete"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'asset-media'
    and public.is_workspace_member(public.path_first_segment_uuid(name))
  );

-- ── 6. RLS policies: survey-deliverables (2) ────────────────────────────────
--
-- Definitions reproduced exactly from 20261106150000_satellite_surveys.sql
-- (read) and 20261107080000_survey_cleanup_on_job_delete.sql (delete).
-- Intentional omission: no member insert policy. The survey worker uploads
-- deliverables with the service-role key, which bypasses RLS.
drop policy if exists "survey_deliverables_member_read" on storage.objects;
create policy "survey_deliverables_member_read"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'survey-deliverables'
    and public.is_workspace_member(public.path_first_segment_uuid(name))
  );

drop policy if exists "survey_deliverables_member_delete" on storage.objects;
create policy "survey_deliverables_member_delete"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'survey-deliverables'
    and public.is_workspace_member(public.path_first_segment_uuid(name))
  );

-- ── 7. RLS policies: workspace-artifacts (3) ────────────────────────────────
--
-- Definitions reproduced exactly from 20270106000000_workspace_artifacts.sql
-- (read) and 20270107000000_artifact_member_push.sql (write, overwrite).
-- Intentional omission: no member delete policy. The engine prunes raw
-- coverage with the service role, as before.
drop policy if exists "workspace_artifacts_member_read" on storage.objects;
create policy "workspace_artifacts_member_read"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'workspace-artifacts'
    and public.is_workspace_member(public.path_first_segment_uuid(name))
  );

drop policy if exists "workspace_artifacts_member_write" on storage.objects;
create policy "workspace_artifacts_member_write"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'workspace-artifacts'
    and public.is_workspace_member(public.path_first_segment_uuid(name))
  );

drop policy if exists "workspace_artifacts_member_overwrite" on storage.objects;
create policy "workspace_artifacts_member_overwrite"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'workspace-artifacts'
    and public.is_workspace_member(public.path_first_segment_uuid(name))
  )
  with check (
    bucket_id = 'workspace-artifacts'
    and public.is_workspace_member(public.path_first_segment_uuid(name))
  );

-- ── 8. Expression index for quota queries ───────────────────────────────────
--
-- The quota SUM queries filter on bucket_id = any(...) and
-- path_first_segment_uuid(name) = workspace_id. This index lets PostgreSQL
-- resolve both conditions without seq-scanning every object in the table.
-- path_first_segment_uuid is IMMUTABLE, so it is valid in an index expression.
create index if not exists storage_objects_quota_workspace_idx
  on storage.objects (bucket_id, (public.path_first_segment_uuid(name)));

-- ── 9. The covered buckets, as a single source of truth ─────────────────────
create or replace function public.workspace_storage_bucket_ids()
returns text[]
language sql
immutable
as $$
  select array[
    'workspace-private',
    'workspace-public',
    'portfolio-media',
    'asset-media',
    'survey-deliverables',
    'workspace-artifacts'
  ]::text[];
$$;

comment on function public.workspace_storage_bucket_ids() is
  'Every Storage bucket whose objects are owned by a workspace and count against its storage quota. Ownership comes from the first path segment being the workspace UUID.';

-- ── 10. Usage RPC: same JSONB shape, now counting every covered bucket ──────
--
-- Objects are attributed by `public.path_first_segment_uuid(name)`, the same
-- function every bucket's RLS policy uses. Objects whose first segment is not
-- a UUID return null from that function and match no workspace, so they are
-- never charged to one.
--
-- `used_bytes` and `file_count` both come from storage.objects so the two
-- numbers describe the same set of objects. Previously `file_count` read the
-- attachments table, which counts metadata rows rather than stored bytes and
-- could not see deliverables, artifacts, or media at all.
create or replace function public.get_workspace_storage_usage(p_workspace_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, storage, pg_temp
as $$
declare
  v_used_bytes bigint;
  v_file_count integer;
  v_limit_bytes bigint;
  v_limit_mb numeric;
  v_purchased_mb numeric;
  v_expiring_mb numeric;
  v_next_expiry timestamptz;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' and not exists (
    select 1 from public.workspace_members wm
    where wm.workspace_id = p_workspace_id
      and wm.user_id = auth.uid()
      and wm.status = 'active'
  ) then
    raise exception 'Not authorised to inspect this workspace storage';
  end if;

  select
    coalesce(sum(coalesce(nullif(o.metadata ->> 'size', '')::bigint, 0)), 0)::bigint,
    count(*)::integer
  into v_used_bytes, v_file_count
  from storage.objects o
  where o.bucket_id = any(public.workspace_storage_bucket_ids())
    and public.path_first_segment_uuid(o.name) = p_workspace_id;

  v_limit_bytes := public.workspace_storage_limit_bytes(p_workspace_id);
  v_limit_mb := v_limit_bytes / 1048576.0;

  select
    coalesce(sum(sp.storage_mb), 0)::numeric,
    coalesce(sum(sp.storage_mb) filter (
      where sp.expires_at is not null and sp.expires_at <= now() + interval '7 days'
    ), 0)::numeric,
    min(sp.expires_at)
  into v_purchased_mb, v_expiring_mb, v_next_expiry
  from public.workspace_storage_purchases sp
  where sp.workspace_id = p_workspace_id
    and not sp.included_in_base_quota
    and sp.starts_at <= now()
    and (sp.expires_at is null or sp.expires_at > now());

  return jsonb_build_object(
    'used_bytes', v_used_bytes,
    'file_count', v_file_count,
    'limit_mb', round(v_limit_mb, 2),
    'base_limit_mb', v_limit_mb - coalesce(v_purchased_mb, 0),
    'purchased_storage_mb', coalesce(v_purchased_mb, 0),
    'expiring_storage_mb', coalesce(v_expiring_mb, 0),
    'next_storage_expiration', v_next_expiry,
    'used_mb', round(v_used_bytes / 1048576.0, 2),
    'percent', case when v_limit_bytes = 0 then 0 else round((v_used_bytes::numeric / v_limit_bytes * 100), 1) end,
    'over_quota', v_used_bytes > v_limit_bytes,
    'upload_allowed', v_used_bytes < v_limit_bytes
  );
end;
$$;

comment on function public.get_workspace_storage_usage(uuid) is
  'Returns file storage usage stats for a workspace across all quota-covered buckets. Requires workspace membership.';

-- ── 11. Enforcement: AFTER trigger with per-workspace advisory lock ─────────
--
-- The trigger fires AFTER the row is written, so the post-write total already
-- includes the row being checked. A transaction-scoped advisory lock keyed by
-- workspace id serializes concurrent uploads to the same workspace: the second
-- transaction blocks on the lock until the first commits or rolls back, then
-- reads a total that includes the first transaction's bytes.
--
-- Race-closure preconditions (R-2): this design depends on READ COMMITTED
-- isolation — the Supabase default. After acquiring the lock, the second
-- transaction's SUM query takes a fresh snapshot that includes the first
-- transaction's committed rows. Under REPEATABLE READ or SERIALIZABLE the
-- snapshot would predate the lock wait and the closure would not hold. The
-- trigger function is VOLATILE (the plpgsql default) because it reads table
-- data that changes between calls; marking it STABLE or IMMUTABLE would be
-- incorrect.
--
-- The pre-write total is reconstructed as:
--   post-write total - new row's bytes + old row's bytes (same-workspace UPDATE)
--   post-write total - new row's bytes (INSERT, or cross-workspace move-in)
--
-- When the post-write total exceeds the limit, the write is allowed only if
-- it is a strict reduction (post-write < pre-write) — an over-quota workspace
-- can shrink an object even if it remains over quota. Growth, same-size
-- writes, and new inserts while over quota are rejected. Raising an exception
-- in an AFTER trigger rolls back the entire statement, including the row
-- write, so a rejected upload leaves no trace.
--
-- INSERT ... ON CONFLICT DO UPDATE fires exactly one of AFTER INSERT or
-- AFTER UPDATE depending on whether the row already existed, so upserts flow
-- through the same logic as plain writes with no special casing.
--
-- No-double-count scope (R-3): the guarantee applies to UPDATE-based moves,
-- where a single row's bucket_id or name changes and the trigger sees both
-- old and new. Same-workspace UPDATE moves subtract the old bytes before
-- adding the new; cross-workspace UPDATE moves check the destination only.
-- The guarantee does not extend to INSERT+DELETE moves performed as two
-- separate statements: the INSERT is checked against the destination quota
-- and the DELETE fires no trigger (deletes are not in the trigger's event
-- list), so a client moving an object as INSERT-then-DELETE relies on the
-- destination check alone.
create or replace function public.enforce_workspace_storage_quota()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, storage, pg_temp
as $$
declare
  v_workspace_id uuid;
  v_old_workspace_id uuid;
  v_post_bytes bigint;
  v_pre_bytes bigint;
  v_limit_bytes bigint;
  v_new_bytes bigint;
  v_old_bytes bigint := 0;
begin
  -- Only covered buckets are quota-managed. Moves out of the covered set
  -- only reduce usage, so they pass through.
  if not (new.bucket_id = any(public.workspace_storage_bucket_ids())) then
    return null;
  end if;

  v_workspace_id := public.path_first_segment_uuid(new.name);
  if v_workspace_id is null then
    -- Legacy or unattributable object: no workspace owns it, so no quota
    -- check applies. This is deliberate, not an oversight.
    return null;
  end if;

  -- Serialize quota checks per workspace for the rest of this transaction.
  -- Concurrent uploads to the same workspace queue here; the lock is released
  -- automatically at commit or rollback.
  perform pg_advisory_xact_lock(
    hashtextextended('storage-quota:' || v_workspace_id::text, 0)
  );

  v_new_bytes := coalesce(nullif(new.metadata ->> 'size', '')::bigint, 0);

  -- Post-write total: the row just written is already visible to this
  -- transaction, so it is included in the sum.
  select coalesce(sum(coalesce(nullif(o.metadata ->> 'size', '')::bigint, 0)), 0)
  into v_post_bytes
  from storage.objects o
  where o.bucket_id = any(public.workspace_storage_bucket_ids())
    and public.path_first_segment_uuid(o.name) = v_workspace_id;

  -- Reconstruct the pre-write total for this workspace.
  if tg_op = 'UPDATE' then
    v_old_workspace_id := public.path_first_segment_uuid(old.name);
    if v_old_workspace_id = v_workspace_id
       and old.bucket_id = any(public.workspace_storage_bucket_ids()) then
      -- Same-workspace update: the old row was counted against this workspace
      -- before the write, so add its bytes back to reconstruct the prior total.
      v_old_bytes := coalesce(nullif(old.metadata ->> 'size', '')::bigint, 0);
    end if;
    -- Cross-workspace move-in: the old row was counted against a different
    -- workspace (or not counted at all), so it contributes nothing here.
  end if;

  v_pre_bytes := v_post_bytes - v_new_bytes + v_old_bytes;
  v_limit_bytes := public.workspace_storage_limit_bytes(v_workspace_id);

  if v_post_bytes > v_limit_bytes then
    -- Over quota. Allow only a strict reduction: an over-quota workspace may
    -- shrink an object even when it remains over the limit. Growth, same-size
    -- writes, and new inserts are rejected. The exception rolls back the
    -- statement, including the row write that fired this trigger.
    if v_post_bytes < v_pre_bytes then
      return null;
    end if;
    raise exception using
      errcode = 'P0002',
      message = 'STORAGE_QUOTA_EXCEEDED: New uploads are paused. Existing files are retained; renew storage or remove files before uploading.';
  end if;

  return null;
end;
$$;

drop trigger if exists enforce_workspace_storage_quota on storage.objects;
create trigger enforce_workspace_storage_quota
  after insert or update of bucket_id, name, metadata on storage.objects
  for each row execute function public.enforce_workspace_storage_quota();

-- ── 12. Grants ──────────────────────────────────────────────────────────────
revoke all on function public.workspace_storage_bucket_ids() from public, anon, authenticated;
grant execute on function public.workspace_storage_bucket_ids() to service_role;
grant execute on function public.get_workspace_storage_usage(uuid) to authenticated;
