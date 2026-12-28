import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { PGlite } from "npm:@electric-sql/pglite@0.3.14";

// The all-bucket storage quota, exercised against an isolated PostgreSQL: no
// Supabase connection or credentials required.
//
// The fixture carries the minimum schema the migration reads: workspaces with
// their base allowance, workspace members for the usage RPC's authorisation
// check and the RLS policies, storage purchases for the add-on limit, and a
// storage.objects table shaped like Supabase's. `auth.uid()` and `auth.jwt()`
// are replaced by settable GUCs so a test can act as a signed-in member or the
// service role.
//
// Concurrency note: PGlite is single-connection, so true multi-connection
// advisory-lock races cannot be reproduced here. The lock/behaviour test
// verifies the lock is acquired and released within a transaction and that
// the quota logic is correct; it does not claim to prove concurrent-upload
// serialisation.
const MIGRATION = new URL(
  "../migrations/20270108000000_workspace_storage_quota_all_buckets.sql",
  import.meta.url,
);

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const WS_A = id(1);
const WS_B = id(2);
const WS_C = id(3);
const OWNER_A = id(101);
const OWNER_B = id(102);
const OUTSIDER = id(103);

const MB = 1048576;

const SCHEMA = `
  create role anon;
  create role authenticated;
  create role service_role;

  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('test.uid', true), '')::uuid
  $$;
  create function auth.jwt() returns jsonb language sql stable as $$
    select coalesce(nullif(current_setting('test.jwt', true), '')::jsonb, '{}'::jsonb)
  $$;

  create schema storage;
  create table storage.buckets (
    id text primary key,
    name text not null,
    public boolean not null default false
  );
  create table storage.objects (
    id uuid primary key default gen_random_uuid(),
    bucket_id text not null references storage.buckets(id),
    name text not null,
    metadata jsonb,
    created_at timestamptz not null default now(),
    unique (bucket_id, name)
  );

  create table public.workspaces (
    id uuid primary key,
    name text,
    storage_limit_mb integer not null default 500
  );
  create table public.profiles (
    id uuid primary key,
    full_name text
  );
  create table public.workspace_members (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid not null references public.workspaces(id),
    user_id uuid not null references public.profiles(id),
    role text not null default 'member',
    status text not null default 'active'
  );
  create table public.workspace_storage_purchases (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid not null references public.workspaces(id),
    storage_mb integer not null,
    included_in_base_quota boolean not null default false,
    starts_at timestamptz not null default now(),
    expires_at timestamptz
  );

  -- The path convention every bucket's RLS policy already relies on.
  create function public.path_first_segment_uuid(path text) returns uuid
  language plpgsql immutable as $$
  declare
    first_segment text;
  begin
    first_segment := split_part(path, '/', 1);
    if first_segment ~* '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
      return first_segment::uuid;
    end if;
    return null;
  end;
  $$;

  -- Membership check used by the RLS policies the migration creates.
  create function public.is_workspace_member(target_workspace_id uuid) returns boolean
  language sql stable security definer set search_path = public as $$
    select exists (
      select 1 from public.workspace_members wm
      where wm.workspace_id = target_workspace_id
        and wm.user_id = auth.uid()
        and wm.status = 'active'
    );
  $$;

  -- The limit function from 20261103120000_billing_credits.sql, reproduced
  -- here so the migration under test has it available.
  create function public.workspace_storage_limit_bytes(p_workspace_id uuid)
  returns bigint
  language sql
  stable
  security definer
  set search_path = public
  as $$
    select (
      coalesce((select w.storage_limit_mb from public.workspaces w where w.id = p_workspace_id), 0)::bigint
      + coalesce((
          select sum(sp.storage_mb)
          from public.workspace_storage_purchases sp
          where sp.workspace_id = p_workspace_id
            and not sp.included_in_base_quota
            and sp.starts_at <= now()
            and (sp.expires_at is null or sp.expires_at > now())
        ), 0)::bigint
    ) * 1048576;
  $$;

  -- The four buckets created by earlier migrations (portfolio_richer,
  -- asset_photos, satellite_surveys, workspace_artifacts). This migration
  -- under test only creates workspace-private and workspace-public; the
  -- others must exist in the fixture for the quota to count them.
  insert into storage.buckets (id, name, public) values
    ('portfolio-media', 'portfolio-media', true),
    ('asset-media', 'asset-media', true),
    ('survey-deliverables', 'survey-deliverables', false),
    ('workspace-artifacts', 'workspace-artifacts', false);
`;

interface Db {
  exec: (sql: string) => Promise<unknown>;
  query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
}

async function actAs(db: Db, userId: string | null, role = "") {
  await db.exec(`set test.uid = '${userId ?? ""}'`);
  await db.exec(`set test.jwt = '${role ? `{"role":"${role}"}` : ""}'`);
}

async function putObject(db: Db, bucket: string, name: string, sizeBytes: number) {
  await db.query(
    "insert into storage.objects (bucket_id, name, metadata) values ($1, $2, $3)",
    [bucket, name, JSON.stringify({ size: sizeBytes })],
  );
}

async function usage(db: Db, workspaceId: string) {
  const { rows } = await db.query<{ get_workspace_storage_usage: Record<string, unknown> }>(
    "select public.get_workspace_storage_usage($1)",
    [workspaceId],
  );
  return rows[0]!.get_workspace_storage_usage;
}

Deno.test("all-bucket storage quota", async (t) => {
  const db = new PGlite();
  const migration = await Deno.readTextFile(MIGRATION);
  try {
    await db.exec(SCHEMA);
    await db.exec(migration);

    await db.query(
      "insert into public.workspaces (id, name) values ($1, 'Harare'), ($2, 'Bulawayo'), ($3, 'Gweru')",
      [WS_A, WS_B, WS_C],
    );
    for (const [userId, name] of [[OWNER_A, "Tariro"], [OWNER_B, "Blessing"], [OUTSIDER, "Rudo"]] as const) {
      await db.query("insert into public.profiles (id, full_name) values ($1, $2)", [userId, name]);
    }
    await db.query(
      "insert into public.workspace_members (workspace_id, user_id, role, status) values" +
        " ($1, $4, 'owner', 'active'), ($2, $5, 'owner', 'active'), ($3, $4, 'owner', 'active')",
      [WS_A, WS_B, WS_C, OWNER_A, OWNER_B],
    );

    await t.step("buckets and all 21 RLS policies are created by the migration", async () => {
      const buckets = await db.query<{ id: string; public: boolean }>(
        "select id, public from storage.buckets where id in ('workspace-private', 'workspace-public') order by id",
      );
      assertEquals(buckets.rows, [
        { id: "workspace-private", public: false },
        { id: "workspace-public", public: true },
      ]);

      const policies = await db.query<{ policyname: string }>(
        "select policyname from pg_policies where tablename = 'objects' and schemaname = 'storage' order by policyname",
      );
      const names = policies.rows.map((r) => r.policyname);
      assertEquals(names.length, 21, "exactly 21 storage.objects policies");
      for (const expected of [
        // workspace-private (4)
        "workspace_private_member_select",
        "workspace_private_member_insert",
        "workspace_private_member_update",
        "workspace_private_member_delete",
        // workspace-public (4)
        "workspace_public_read",
        "workspace_public_member_insert",
        "workspace_public_member_update",
        "workspace_public_member_delete",
        // portfolio-media (4)
        "portfolio_media_public_read",
        "portfolio_media_member_insert",
        "portfolio_media_member_update",
        "portfolio_media_member_delete",
        // asset-media (4)
        "asset_media_public_read",
        "asset_media_member_insert",
        "asset_media_member_update",
        "asset_media_member_delete",
        // survey-deliverables (2)
        "survey_deliverables_member_read",
        "survey_deliverables_member_delete",
        // workspace-artifacts (3)
        "workspace_artifacts_member_read",
        "workspace_artifacts_member_write",
        "workspace_artifacts_member_overwrite",
      ]) {
        assertEquals(names.includes(expected), true, `policy ${expected} should exist`);
      }
    });

    await t.step("no custom index or ALTER on storage.objects — the migration is storage-admin safe", async () => {
      // The migration must not create any index on storage.objects (Supabase
      // owns the table as supabase_storage_admin; custom indexes fail with
      // SQLSTATE 42501 on a fresh stack). Verify none of our doing exists.
      const indexes = await db.query<{ indexname: string }>(
        "select indexname from pg_indexes where schemaname = 'storage' and tablename = 'objects' and indexname = 'storage_objects_quota_workspace_idx'",
      );
      assertEquals(indexes.rows.length, 0, "no custom quota index on storage.objects");

      // The migration's executable SQL must not contain ALTER TABLE or CREATE
      // INDEX targeting storage.objects. Strip `--` line comments first: the
      // migration's explanatory comments intentionally quote the forbidden
      // statements (e.g. "does not issue `alter table storage.objects ...`"),
      // and those mentions are documentation, not executable SQL. No string
      // literal in this migration contains `--`, so naive stripping is safe
      // here; if one ever does, switch to a real SQL tokenizer.
      const migrationText = await Deno.readTextFile(MIGRATION);
      const executableSql = migrationText.replace(/--[^\n]*/g, "");
      assertEquals(
        /alter\s+table\s+storage\.objects/i.test(executableSql),
        false,
        "migration must not ALTER storage.objects",
      );
      assertEquals(
        /create\s+index[^;]*?storage\.objects/i.test(executableSql),
        false,
        "migration must not CREATE INDEX on storage.objects",
      );
      // Also confirm the old custom index name is gone from executable SQL.
      assertEquals(
        executableSql.includes("storage_objects_quota_workspace_idx"),
        false,
        "old custom index name must not appear in executable SQL",
      );
    });

    await t.step("usage RPC EXECUTE is revoked from PUBLIC/anon and granted only to authenticated + service_role", async () => {
      // Defense in depth: PostgreSQL grants EXECUTE on new functions to PUBLIC
      // by default, so without the migration's revoke this assertion would fail
      // for anon — which is exactly the regression it guards. The RPC keeps its
      // own membership/service-role check; this only narrows who can call it.
      const canExecute = async (role: string) => {
        const { rows } = await db.query<{ ok: boolean }>(
          "select has_function_privilege($1, 'public.get_workspace_storage_usage(uuid)', 'EXECUTE') as ok",
          [role],
        );
        return rows[0]!.ok;
      };
      assertEquals(await canExecute("anon"), false, "anon must lack EXECUTE on the usage RPC");
      assertEquals(await canExecute("authenticated"), true, "authenticated retains EXECUTE");
      assertEquals(await canExecute("service_role"), true, "service_role retains EXECUTE");
    });

    await t.step("usage counts every covered bucket for the owning workspace", async () => {
      await actAs(db, null, "service_role");
      await putObject(db, "workspace-private", `${WS_A}/doc-1.pdf`, 10 * MB);
      await putObject(db, "workspace-public", `${WS_A}/share-1.pdf`, 20 * MB);
      await putObject(db, "portfolio-media", `${WS_A}/avatar-1.jpg`, 3 * MB);
      await putObject(db, "asset-media", `${WS_A}/photo-1.jpg`, 5 * MB);
      await putObject(db, "survey-deliverables", `${WS_A}/${id(301)}/report.pdf`, 7 * MB);
      await putObject(db, "workspace-artifacts", `${WS_A}/raw/site-a/cache-1/dem.tif`, 15 * MB);

      const u = await usage(db, WS_A);
      assertEquals(u.used_bytes, 60 * MB, "all six buckets summed");
      assertEquals(u.file_count, 6, "one object per bucket");
      assertEquals(u.used_mb, 60);
      assertEquals(u.limit_mb, 500, "base allowance unchanged");
      assertEquals(u.over_quota, false);
      assertEquals(u.upload_allowed, true);
    });

    await t.step("one workspace is never charged for another workspace's objects", async () => {
      await actAs(db, null, "service_role");
      await putObject(db, "workspace-private", `${WS_B}/doc-b.pdf`, 100 * MB);
      await putObject(db, "portfolio-media", `${WS_B}/banner-1.jpg`, 50 * MB);
      await putObject(db, "survey-deliverables", `${WS_B}/${id(302)}/map.kmz`, 25 * MB);

      const a = await usage(db, WS_A);
      assertEquals(a.used_bytes, 60 * MB, "workspace A unchanged by B's uploads");
      assertEquals(a.file_count, 6);

      const b = await usage(db, WS_B);
      assertEquals(b.used_bytes, 175 * MB);
      assertEquals(b.file_count, 3);
    });

    await t.step("objects with a non-UUID first segment are legacy and uncounted", async () => {
      await actAs(db, null, "service_role");
      await putObject(db, "workspace-private", `not-a-uuid/old-file.pdf`, 999 * MB);
      await putObject(db, "portfolio-media", `legacy/avatar.jpg`, 999 * MB);
      await putObject(db, "workspace-artifacts", `no-workspace-here/file.bin`, 999 * MB);

      const a = await usage(db, WS_A);
      assertEquals(a.used_bytes, 60 * MB, "unattributable objects charge no one");
      const b = await usage(db, WS_B);
      assertEquals(b.used_bytes, 175 * MB);
    });

    await t.step("canonical prefix attribution: uppercase, mixed-case, and bare UUIDs are legacy and uncounted", async () => {
      await actAs(db, null, "service_role");
      // Use UUIDs with hex letters (a-f) so case variations are meaningful.
      // The id() helper produces all-digit UUIDs where toUpperCase() is a no-op.
      const WS_UPPER = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
      const WS_LOWER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      // Uppercase UUID first segment: path_first_segment_uuid parses it, but
      // the canonical prefix match (name LIKE '<lowercase-uuid>/%') does not.
      await putObject(db, "workspace-private", `${WS_UPPER}/upper-file.pdf`, 500 * MB);
      // Bare lowercase UUID with no slash suffix.
      await putObject(db, "workspace-private", WS_LOWER, 500 * MB);
      // Mixed-case UUID.
      await putObject(db, "portfolio-media", `AAAAAAAA-aaaa-4aaa-8aaa-aaaaaaaaaaaa/mixed.jpg`, 500 * MB);

      // None of these match any workspace's canonical prefix; existing
      // canonical usage is untouched.
      const a = await usage(db, WS_A);
      assertEquals(a.used_bytes, 60 * MB, "noncanonical UUID forms charge no one");
      assertEquals(a.file_count, 6, "noncanonical objects not counted in file_count either");

      // Even a workspace whose id IS the lowercase form of the uppercase UUID
      // does not count the uppercase-named or bare-UUID objects.
      await db.query("insert into public.workspaces (id, name) values ($1, 'CaseTest') on conflict (id) do nothing", [WS_LOWER]);
      await db.query(
        "insert into public.workspace_members (workspace_id, user_id, role, status) values ($1, $2, 'owner', 'active') on conflict do nothing",
        [WS_LOWER, OWNER_A],
      );
      const lowerUsage = await usage(db, WS_LOWER);
      assertEquals(lowerUsage.used_bytes, 0, "uppercase-named object not counted even for the matching lowercase workspace");
      assertEquals(lowerUsage.file_count, 0);

      // Clean up the noncanonical rows and the extra workspace so later steps
      // see a stable state.
      await db.query("delete from storage.objects where name in ($1, $2, $3)", [
        `${WS_UPPER}/upper-file.pdf`,
        WS_LOWER,
        `AAAAAAAA-aaaa-4aaa-8aaa-aaaaaaaaaaaa/mixed.jpg`,
      ]);
      await db.query("delete from public.workspace_members where workspace_id = $1", [WS_LOWER]);
      await db.query("delete from public.workspaces where id = $1", [WS_LOWER]);
    });

    await t.step("a noncanonical (uppercase UUID) service-role write passes through the trigger uncounted", async () => {
      await actAs(db, null, "service_role");
      // Service role bypasses RLS, so the WITH CHECK canonical-prefix guard
      // does not apply. The trigger must still pass the write through
      // uncounted because the name does not match the canonical prefix.
      // Use a UUID with hex letters so the case difference is real.
      // WS_B currently holds 175 MB across 3 canonical objects.
      const UPPER_B = "BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB";
      await putObject(db, "workspace-private", `${UPPER_B}/huge-upper.bin`, 10_000 * MB);
      const b = await usage(db, WS_B);
      assertEquals(b.used_bytes, 175 * MB, "uppercase-UUID write not charged to workspace B");
      assertEquals(b.file_count, 3, "uppercase-UUID write not counted in file_count");
      // The row exists (the write was not rejected), just uncounted.
      const row = await db.query<{ name: string }>(
        "select name from storage.objects where bucket_id = 'workspace-private' and name = $1",
        [`${UPPER_B}/huge-upper.bin`],
      );
      assertEquals(row.rows.length, 1, "the noncanonical row was written, just not counted");
      // Clean up so later steps see a stable state.
      await db.query("delete from storage.objects where bucket_id = 'workspace-private' and name = $1", [`${UPPER_B}/huge-upper.bin`]);
    });

    await t.step("the usage RPC refuses non-members", async () => {
      await actAs(db, OUTSIDER);
      await assertRejects(() => usage(db, WS_A), Error, "Not authorised");
    });

    await t.step("purchased add-ons raise the limit on top of the 500 MB base", async () => {
      await actAs(db, null, "service_role");
      await db.query(
        "insert into public.workspace_storage_purchases (workspace_id, storage_mb, included_in_base_quota, starts_at, expires_at)" +
          " values ($1, 10240, false, now() - interval '1 day', now() + interval '30 days')",
        [WS_C],
      );
      // An expired add-on must not count.
      await db.query(
        "insert into public.workspace_storage_purchases (workspace_id, storage_mb, included_in_base_quota, starts_at, expires_at)" +
          " values ($1, 50000, false, now() - interval '60 days', now() - interval '1 day')",
        [WS_C],
      );

      const u = await usage(db, WS_C);
      assertEquals(u.limit_mb, 500 + 10240);
      assertEquals(u.base_limit_mb, 500);
      assertEquals(u.purchased_storage_mb, 10240);
    });

    await t.step("enforcement fires on every covered bucket", async () => {
      await actAs(db, null, "service_role");
      // WS_B has a 500 MB base, no add-ons, and already holds 175 MB.
      // A 400 MB upload would take it to 575 MB — over the limit.
      for (const [bucket, name] of [
        ["workspace-artifacts", `${WS_B}/output/site-b/cache-9/big.tif`],
        ["portfolio-media", `${WS_B}/showcase-huge.jpg`],
        ["survey-deliverables", `${WS_B}/${id(303)}/huge.pdf`],
        ["asset-media", `${WS_B}/photo-huge.jpg`],
        ["workspace-private", `${WS_B}/huge-doc.pdf`],
        ["workspace-public", `${WS_B}/huge-share.pdf`],
      ] as const) {
        await assertRejects(
          () => putObject(db, bucket, name, 400 * MB),
          Error,
          "STORAGE_QUOTA_EXCEEDED",
          `${bucket} should enforce quota`,
        );
      }
      // Verify the rejected writes left no trace (AFTER trigger rolls back).
      const b = await usage(db, WS_B);
      assertEquals(b.used_bytes, 175 * MB, "rejected uploads left no objects behind");
      assertEquals(b.file_count, 3);

      // An upload that fits is allowed.
      await putObject(db, "workspace-artifacts", `${WS_B}/output/site-b/cache-9/small.tif`, 100 * MB);
      const b2 = await usage(db, WS_B);
      assertEquals(b2.used_bytes, 275 * MB);
    });

    await t.step("a legacy object passes enforcement uncounted", async () => {
      await actAs(db, null, "service_role");
      // No UUID first segment: no workspace owns it, so no quota check applies,
      // even though the size would exceed any workspace's limit.
      await putObject(db, "workspace-private", `orphan/huge.bin`, 10_000 * MB);
      const a = await usage(db, WS_A);
      assertEquals(a.used_bytes, 60 * MB, "still not charged to anyone");
    });

    await t.step("updating an object in place does not double count", async () => {
      await actAs(db, null, "service_role");
      // Replace WS_A's 10 MB private doc with a 12 MB version.
      await db.query(
        "update storage.objects set metadata = $1 where bucket_id = 'workspace-private' and name = $2",
        [JSON.stringify({ size: 12 * MB }), `${WS_A}/doc-1.pdf`],
      );
      const a = await usage(db, WS_A);
      assertEquals(a.used_bytes, 62 * MB, "old 10 MB replaced by 12 MB, not added");
      assertEquals(a.file_count, 6, "still six objects");
    });

    await t.step("moving an object between buckets in the same workspace does not double count", async () => {
      await actAs(db, null, "service_role");
      // Move the 12 MB doc from workspace-private to workspace-public.
      await db.query(
        "update storage.objects set bucket_id = 'workspace-public' where bucket_id = 'workspace-private' and name = $1",
        [`${WS_A}/doc-1.pdf`],
      );
      const a = await usage(db, WS_A);
      assertEquals(a.used_bytes, 62 * MB, "same bytes, new bucket");
      assertEquals(a.file_count, 6);
    });

    await t.step("moving an object to another workspace checks only the destination", async () => {
      await actAs(db, null, "service_role");
      // Move WS_A's 3 MB portfolio avatar to WS_B (275 MB of 500 MB used).
      await db.query(
        "update storage.objects set name = $1 where bucket_id = 'portfolio-media' and name = $2",
        [`${WS_B}/avatar-moved.jpg`, `${WS_A}/avatar-1.jpg`],
      );
      const a = await usage(db, WS_A);
      assertEquals(a.used_bytes, 59 * MB, "source workspace shrinks");
      const b = await usage(db, WS_B);
      assertEquals(b.used_bytes, 278 * MB, "destination grows by exactly the object's size");

      // WS_B has 222 MB free. A 300 MB object moved in must be rejected.
      await putObject(db, "workspace-private", `${WS_A}/big-file.bin`, 300 * MB);
      await assertRejects(
        () =>
          db.query(
            "update storage.objects set name = $1 where bucket_id = 'workspace-private' and name = $2",
            [`${WS_B}/big-file-moved.bin`, `${WS_A}/big-file.bin`],
          ),
        Error,
        "STORAGE_QUOTA_EXCEEDED",
      );
      // The rejected move left both workspaces unchanged (AFTER trigger rolls back).
      const aAfter = await usage(db, WS_A);
      assertEquals(aAfter.used_bytes, 359 * MB, "source keeps the object after rejected move");
      const bAfter = await usage(db, WS_B);
      assertEquals(bAfter.used_bytes, 278 * MB, "destination unchanged after rejected move");
    });

    await t.step("an over-quota workspace can shrink but not grow", async () => {
      await actAs(db, null, "service_role");
      // WS_C has a 10240 MB add-on. Expire it and lower the base to 50 MB.
      await db.query(
        "update public.workspace_storage_purchases set expires_at = now() - interval '1 day' where workspace_id = $1",
        [WS_C],
      );
      await db.query("update public.workspaces set storage_limit_mb = 50 where id = $1", [WS_C]);

      // Load 50 MB — exactly at the limit.
      await putObject(db, "workspace-private", `${WS_C}/fills-quota.bin`, 50 * MB);
      // One more byte of growth is rejected.
      await assertRejects(
        () => putObject(db, "workspace-private", `${WS_C}/over-quota.bin`, 1 * MB),
        Error,
        "STORAGE_QUOTA_EXCEEDED",
      );

      // Lower the limit below current usage: now genuinely over quota.
      await db.query("update public.workspaces set storage_limit_mb = 30 where id = $1", [WS_C]);
      const over = await usage(db, WS_C);
      assertEquals(over.over_quota, true);
      assertEquals(over.used_bytes, 50 * MB);

      // Growth while over quota is rejected.
      await assertRejects(
        () => putObject(db, "workspace-private", `${WS_C}/another.bin`, 1 * MB),
        Error,
        "STORAGE_QUOTA_EXCEEDED",
      );

      // Same-size write while over quota is rejected (not a strict reduction).
      await assertRejects(
        () =>
          db.query(
            "update storage.objects set metadata = $1 where bucket_id = 'workspace-private' and name = $2",
            [JSON.stringify({ size: 50 * MB }), `${WS_C}/fills-quota.bin`],
          ),
        Error,
        "STORAGE_QUOTA_EXCEEDED",
      );

      // Shrinking is allowed even though the result is still over the 30 MB limit.
      // 50 MB -> 40 MB: post-write 40 > 30 (still over), but 40 < 50 (strict reduction).
      await db.query(
        "update storage.objects set metadata = $1 where bucket_id = 'workspace-private' and name = $2",
        [JSON.stringify({ size: 40 * MB }), `${WS_C}/fills-quota.bin`],
      );
      const shrunk = await usage(db, WS_C);
      assertEquals(shrunk.used_bytes, 40 * MB, "50 MB replaced by 40 MB");
      assertEquals(shrunk.over_quota, true, "still over the 30 MB limit, but the shrink was allowed");

      // Shrinking further below the limit is also allowed.
      await db.query(
        "update storage.objects set metadata = $1 where bucket_id = 'workspace-private' and name = $2",
        [JSON.stringify({ size: 10 * MB }), `${WS_C}/fills-quota.bin`],
      );
      const under = await usage(db, WS_C);
      assertEquals(under.used_bytes, 10 * MB);
      assertEquals(under.over_quota, false);
    });

    await t.step("upsert (INSERT ... ON CONFLICT DO UPDATE) near quota is handled correctly", async () => {
      await actAs(db, null, "service_role");
      // WS_C now has 10 MB used, 30 MB limit. 20 MB free.

      // Upsert a NEW 15 MB file: fires AFTER INSERT, fits (10 + 15 = 25 <= 30).
      await db.query(
        `insert into storage.objects (bucket_id, name, metadata) values ($1, $2, $3)
         on conflict (bucket_id, name) do update set metadata = excluded.metadata`,
        ["workspace-private", `${WS_C}/upsert-new.bin`, JSON.stringify({ size: 15 * MB })],
      );
      let c = await usage(db, WS_C);
      assertEquals(c.used_bytes, 25 * MB, "new upsert added 15 MB");

      // Upsert the SAME file with a larger size (15 -> 25 MB): fires AFTER UPDATE.
      // Post-write: 10 + 25 = 35 > 30. Pre-write: 35 - 25 + 15 = 25. Growth → reject.
      await assertRejects(
        () =>
          db.query(
            `insert into storage.objects (bucket_id, name, metadata) values ($1, $2, $3)
             on conflict (bucket_id, name) do update set metadata = excluded.metadata`,
            ["workspace-private", `${WS_C}/upsert-new.bin`, JSON.stringify({ size: 25 * MB })],
          ),
        Error,
        "STORAGE_QUOTA_EXCEEDED",
      );
      c = await usage(db, WS_C);
      assertEquals(c.used_bytes, 25 * MB, "rejected upsert left the original 15 MB intact");

      // Upsert the same file with a SMALLER size (15 -> 5 MB): strict reduction, allowed.
      await db.query(
        `insert into storage.objects (bucket_id, name, metadata) values ($1, $2, $3)
         on conflict (bucket_id, name) do update set metadata = excluded.metadata`,
        ["workspace-private", `${WS_C}/upsert-new.bin`, JSON.stringify({ size: 5 * MB })],
      );
      c = await usage(db, WS_C);
      assertEquals(c.used_bytes, 15 * MB, "upsert shrink: 10 + 5 = 15 MB");

      // Upsert a new file that would exceed: 15 + 20 = 35 > 30 → reject.
      await assertRejects(
        () =>
          db.query(
            `insert into storage.objects (bucket_id, name, metadata) values ($1, $2, $3)
             on conflict (bucket_id, name) do update set metadata = excluded.metadata`,
            ["workspace-private", `${WS_C}/upsert-big.bin`, JSON.stringify({ size: 20 * MB })],
          ),
        Error,
        "STORAGE_QUOTA_EXCEEDED",
      );
      c = await usage(db, WS_C);
      assertEquals(c.used_bytes, 15 * MB, "rejected new upsert left no trace");
    });

    await t.step("the advisory lock is acquired and released within the transaction", async () => {
      await actAs(db, null, "service_role");
      // Verify the lock key formula produces a stable bigint for a workspace.
      const lockKey = await db.query<{ k: string }>(
        "select hashtextextended('storage-quota:' || $1::text, 0)::text as k",
        [WS_A],
      );
      assertEquals(typeof lockKey.rows[0]!.k, "string", "lock key is a bigint");
      const lockKey2 = await db.query<{ k: string }>(
        "select hashtextextended('storage-quota:' || $1::text, 0)::text as k",
        [WS_A],
      );
      assertEquals(lockKey.rows[0]!.k, lockKey2.rows[0]!.k, "lock key is deterministic");

      // Different workspaces produce different lock keys.
      const lockKeyB = await db.query<{ k: string }>(
        "select hashtextextended('storage-quota:' || $1::text, 0)::text as k",
        [WS_B],
      );
      assertEquals(lockKey.rows[0]!.k !== lockKeyB.rows[0]!.k, true, "different workspaces have different keys");

      // Within an explicit transaction, the advisory lock is held after the
      // trigger fires and released at commit. We verify by checking pg_locks
      // from the same connection inside the transaction.
      await db.exec("begin");
      try {
        await putObject(db, "workspace-private", `${WS_A}/lock-test.bin`, 1 * MB);
        const locks = await db.query<{ locktype: string; mode: string; granted: boolean }>(
          "select locktype, mode, granted from pg_locks where locktype = 'advisory'",
        );
        const advisory = locks.rows.filter((l) => l.locktype === "advisory");
        assertEquals(advisory.length > 0, true, "advisory lock is held inside the transaction");
        assertEquals(advisory.some((l) => l.granted), true, "advisory lock is granted");
      } finally {
        await db.exec("commit");
      }

      // After commit, the transaction-scoped lock is released.
      const locksAfter = await db.query<{ locktype: string }>(
        "select locktype from pg_locks where locktype = 'advisory'",
      );
      assertEquals(locksAfter.rows.length, 0, "advisory xact lock released after commit");

      // Clean up the test object.
      await db.query("delete from storage.objects where name = $1", [`${WS_A}/lock-test.bin`]);
    });

    await t.step("objects in non-covered buckets are ignored entirely", async () => {
      await actAs(db, null, "service_role");
      await db.exec("insert into storage.buckets (id, name, public) values ('other-bucket', 'other-bucket', false) on conflict (id) do nothing");
      const before = await usage(db, WS_A);
      await putObject(db, "other-bucket", `${WS_A}/unrelated.bin`, 500 * MB);
      const after = await usage(db, WS_A);
      assertEquals(after.used_bytes, before.used_bytes, "non-covered bucket not counted");
      // And enforcement does not fire for it either — a huge upload succeeds.
      await putObject(db, "other-bucket", `${WS_A}/unrelated-2.bin`, 5000 * MB);
      const final = await usage(db, WS_A);
      assertEquals(final.used_bytes, before.used_bytes, "still not counted");
    });
  } finally {
    await db.close();
  }
});
