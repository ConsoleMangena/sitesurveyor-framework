-- ── Members may add to their own archive ─────────────────────
--
-- The Sandbox runs two ways. Pointed at a hosted engine, the engine fetches and
-- uploads, and the service role writes rows — the archive fills itself. Running
-- as a desktop sidecar, the engine is *your machine*: no service role, no
-- platform, no way to upload on your behalf. So the files that make a desktop
-- worth using never leave it, and a laptop that dies takes them with it.
--
-- The fix is for the signed-in client to push a local file itself, with the
-- user's own token. That needs write policies, which the previous migration
-- deliberately withheld. What is granted here is narrow on purpose:
--
--   * storage: insert/update only under `workspace-artifacts/<workspace_id>/…`
--     where `<workspace_id>` is a workspace the caller is an active member of.
--     The path is the permission, the same convention the read policy uses.
--   * rows: insert/update only for `workspace_id` values they are a member of.
--
-- What this does *not* grant: reading or writing another workspace's objects
-- (the path check refuses), or deleting anything (no delete policy; the engine
-- prunes raw coverage with the service role, as before).
--
-- One honest limit: RLS cannot prove that the object an inserted row describes
-- was ever uploaded. A member could write a row naming a path they never
-- stored. That row is inside their own workspace, describes bytes only they can
-- read, and resolves to a 404 on restore — a dead entry, not a leak. The
-- alternative (a server round trip for every push) would mean the desktop
-- cannot push at all, which is the feature.

drop policy if exists "workspace_artifacts_insert_member" on public.workspace_artifacts;
create policy "workspace_artifacts_insert_member"
  on public.workspace_artifacts for insert
  to authenticated
  with check (public.is_workspace_member(workspace_id));

-- Pushing the same file twice updates the row rather than failing on the
-- unique (bucket, path): re-uploading a corrected dossier is the normal case.
drop policy if exists "workspace_artifacts_update_member" on public.workspace_artifacts;
create policy "workspace_artifacts_update_member"
  on public.workspace_artifacts for update
  to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));

drop policy if exists "workspace_artifacts_member_write" on storage.objects;
create policy "workspace_artifacts_member_write"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'workspace-artifacts'
    and public.is_workspace_member(public.path_first_segment_uuid(name))
  );

-- Supabase's upload uses upsert, which is an UPDATE when the object exists.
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

comment on policy "workspace_artifacts_member_write" on storage.objects is
  'A member may write under their own workspace prefix only; the path is the permission.';
