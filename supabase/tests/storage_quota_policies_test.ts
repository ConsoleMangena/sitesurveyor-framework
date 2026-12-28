import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { PGlite } from "npm:@electric-sql/pglite@0.3.14";

// RLS policy tests for the workspace-private and workspace-public storage
// buckets, exercised against an isolated PostgreSQL via PGlite.
//
// PGlite connects as a superuser, which always bypasses RLS. To make the
// policies enforceable, this test creates non-superuser roles, grants them
// table privileges, enables RLS on storage.objects, and then SET ROLEs to the
// role under test. The table owner is the superuser, so RLS would not apply to
// it — but SET ROLE to a non-superuser role makes the policies bind.
//
// `auth.uid()` is replaced by a settable GUC so each test can act as a given
// user, exactly as a signed-in Supabase client would.
const MIGRATION = new URL(
  "../migrations/20270108000000_workspace_storage_quota_all_buckets.sql",
  import.meta.url,
);

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const WS_A = id(1);
const WS_B = id(2);
const MEMBER_A = id(101);
const MEMBER_B = id(102);
const OUTSIDER = id(103);

const MB = 1048576;

const SCHEMA = `
  -- Non-superuser roles that RLS will bind to.
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin;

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

  create function public.is_workspace_member(target_workspace_id uuid) returns boolean
  language sql stable security definer set search_path = public as $$
    select exists (
      select 1 from public.workspace_members wm
      where wm.workspace_id = target_workspace_id
        and wm.user_id = auth.uid()
        and wm.status = 'active'
    );
  $$;

  create function public.workspace_storage_limit_bytes(p_workspace_id uuid)
  returns bigint
  language sql stable security definer set search_path = public as $$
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

  -- RLS must be enabled on storage.objects for the policies to bind when we
  -- SET ROLE. The migration no longer issues ALTER TABLE ... ENABLE ROW LEVEL
  -- SECURITY on storage.objects (Supabase owns the table and already enables
  -- RLS; the ALTER fails with SQLSTATE 42501 on a fresh stack), so the test
  -- fixture enables it here.
  alter table storage.objects enable row level security;

  -- Grant the roles the privileges Supabase grants them, so that RLS (not
  -- missing privileges) is what allows or denies each operation.
  grant usage on schema storage to anon, authenticated, service_role;
  grant usage on schema public to anon, authenticated, service_role;
  grant select, insert, update, delete on storage.objects to anon, authenticated, service_role;
  grant select on storage.buckets to anon, authenticated, service_role;
  grant select on public.workspaces to anon, authenticated, service_role;
  grant select on public.workspace_members to anon, authenticated, service_role;
  grant select on public.profiles to anon, authenticated, service_role;
  grant execute on function public.path_first_segment_uuid(text) to anon, authenticated, service_role;
  grant execute on function public.is_workspace_member(uuid) to anon, authenticated, service_role;
  grant execute on function public.workspace_storage_limit_bytes(uuid) to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;
  grant execute on function auth.jwt() to anon, authenticated, service_role;
`;

interface Db {
  exec: (sql: string) => Promise<unknown>;
  query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
}

async function actAs(db: Db, role: string, userId: string | null) {
  await db.exec(`set role ${role}`);
  await db.exec(`set test.uid = '${userId ?? ""}'`);
  await db.exec(`set test.jwt = '{"role":"${role}"}'`);
}

async function resetRole(db: Db) {
  await db.exec("reset role");
  await db.exec("set test.uid = ''");
  await db.exec("set test.jwt = ''");
}

async function seedObject(db: Db, bucket: string, name: string, sizeBytes: number) {
  await db.query(
    "insert into storage.objects (bucket_id, name, metadata) values ($1, $2, $3)",
    [bucket, name, JSON.stringify({ size: sizeBytes })],
  );
}

Deno.test("storage RLS policies for workspace-private and workspace-public", async (t) => {
  const db = new PGlite();
  const migration = await Deno.readTextFile(MIGRATION);
  try {
    await db.exec(SCHEMA);
    await db.exec(migration);

    // Seed workspaces, profiles, and memberships as the superuser.
    await db.query(
      "insert into public.workspaces (id, name) values ($1, 'Harare'), ($2, 'Bulawayo')",
      [WS_A, WS_B],
    );
    for (const [userId, name] of [[MEMBER_A, "Tariro"], [MEMBER_B, "Blessing"], [OUTSIDER, "Rudo"]] as const) {
      await db.query("insert into public.profiles (id, full_name) values ($1, $2)", [userId, name]);
    }
    await db.query(
      "insert into public.workspace_members (workspace_id, user_id, role, status) values" +
        " ($1, $3, 'owner', 'active'), ($2, $4, 'owner', 'active')",
      [WS_A, WS_B, MEMBER_A, MEMBER_B],
    );

    // Seed one private and one public object per workspace as the superuser.
    await seedObject(db, "workspace-private", `${WS_A}/private-a.pdf`, 10 * MB);
    await seedObject(db, "workspace-private", `${WS_B}/private-b.pdf`, 10 * MB);
    await seedObject(db, "workspace-public", `${WS_A}/public-a.pdf`, 10 * MB);
    await seedObject(db, "workspace-public", `${WS_B}/public-b.pdf`, 10 * MB);

    await t.step("member A can read and write their own workspace-private objects", async () => {
      await actAs(db, "authenticated", MEMBER_A);

      // Read own private object.
      const own = await db.query<{ name: string }>(
        "select name from storage.objects where bucket_id = 'workspace-private' and name = $1",
        [`${WS_A}/private-a.pdf`],
      );
      assertEquals(own.rows.length, 1, "member A can read their own private object");

      // Insert into own private prefix.
      await db.query(
        "insert into storage.objects (bucket_id, name, metadata) values ('workspace-private', $1, $2)",
        [`${WS_A}/new-file.pdf`, JSON.stringify({ size: 1 * MB })],
      );

      // Update own private object.
      await db.query(
        "update storage.objects set metadata = $1 where bucket_id = 'workspace-private' and name = $2",
        [JSON.stringify({ size: 2 * MB }), `${WS_A}/new-file.pdf`],
      );

      // Delete own private object.
      await db.query(
        "delete from storage.objects where bucket_id = 'workspace-private' and name = $1",
        [`${WS_A}/new-file.pdf`],
      );

      await resetRole(db);
    });

    await t.step("member A cannot read member B's workspace-private objects", async () => {
      await actAs(db, "authenticated", MEMBER_A);
      const foreign = await db.query<{ name: string }>(
        "select name from storage.objects where bucket_id = 'workspace-private' and name = $1",
        [`${WS_B}/private-b.pdf`],
      );
      assertEquals(foreign.rows.length, 0, "member A sees zero rows for B's private object");
      await resetRole(db);
    });

    await t.step("member A cannot write under member B's workspace-private prefix", async () => {
      await actAs(db, "authenticated", MEMBER_A);

      // INSERT with a failing WITH CHECK raises an RLS violation.
      await assertRejects(
        () =>
          db.query(
            "insert into storage.objects (bucket_id, name, metadata) values ('workspace-private', $1, $2)",
            [`${WS_B}/evil.pdf`, JSON.stringify({ size: 1 * MB })],
          ),
        Error,
        "row-level security",
      );

      // UPDATE and DELETE with a failing USING clause see zero rows (the rows
      // are invisible), so they affect 0 rows rather than raising. Verify both
      // the row count and that B's data is untouched.
      const upd = await db.query<{ count: number }>(
        "with r as (update storage.objects set metadata = $1 where bucket_id = 'workspace-private' and name = $2 returning 1) select count(*)::int as count from r",
        [JSON.stringify({ size: 99 * MB }), `${WS_B}/private-b.pdf`],
      );
      assertEquals(upd.rows[0]!.count, 0, "UPDATE on B's private object affects 0 rows");

      const del = await db.query<{ count: number }>(
        "with r as (delete from storage.objects where bucket_id = 'workspace-private' and name = $1 returning 1) select count(*)::int as count from r",
        [`${WS_B}/private-b.pdf`],
      );
      assertEquals(del.rows[0]!.count, 0, "DELETE on B's private object affects 0 rows");

      await resetRole(db);

      // Verify B's object is untouched.
      const check = await db.query<{ metadata: { size: number } }>(
        "select metadata from storage.objects where bucket_id = 'workspace-private' and name = $1",
        [`${WS_B}/private-b.pdf`],
      );
      assertEquals(check.rows.length, 1, "B's object still exists");
      assertEquals(check.rows[0]!.metadata.size, 10 * MB, "B's object is unmodified");
    });

    await t.step("anonymous users cannot read workspace-private objects", async () => {
      await actAs(db, "anon", null);
      const rows = await db.query<{ name: string }>(
        "select name from storage.objects where bucket_id = 'workspace-private'",
      );
      assertEquals(rows.rows.length, 0, "anon sees zero private objects");

      await assertRejects(
        () =>
          db.query(
            "insert into storage.objects (bucket_id, name, metadata) values ('workspace-private', $1, $2)",
            [`${WS_A}/anon-upload.pdf`, JSON.stringify({ size: 1 * MB })],
          ),
        Error,
        "row-level security",
      );
      await resetRole(db);
    });

    await t.step("anonymous users can read workspace-public objects", async () => {
      await actAs(db, "anon", null);
      const rows = await db.query<{ name: string }>(
        "select name from storage.objects where bucket_id = 'workspace-public' order by name",
      );
      assertEquals(rows.rows.length, 2, "anon can read all public objects");
      await resetRole(db);
    });

    await t.step("anonymous users cannot write to workspace-public", async () => {
      await actAs(db, "anon", null);
      await assertRejects(
        () =>
          db.query(
            "insert into storage.objects (bucket_id, name, metadata) values ('workspace-public', $1, $2)",
            [`${WS_A}/anon-public.pdf`, JSON.stringify({ size: 1 * MB })],
          ),
        Error,
        "row-level security",
      );
      await resetRole(db);
    });

    await t.step("anonymous public read works only for workspace-public, not other buckets", async () => {
      await actAs(db, "anon", null);
      // portfolio-media has its own public-read policy from an earlier migration,
      // but it is not created in this test's schema — only the policies from THIS
      // migration exist. So anon should see only workspace-public rows.
      const allRows = await db.query<{ bucket_id: string }>(
        "select distinct bucket_id from storage.objects",
      );
      const buckets = allRows.rows.map((r) => r.bucket_id);
      assertEquals(buckets, ["workspace-public"], "anon sees only workspace-public bucket");
      await resetRole(db);
    });

    await t.step("member A cannot write under member B's workspace-public prefix", async () => {
      await actAs(db, "authenticated", MEMBER_A);
      await assertRejects(
        () =>
          db.query(
            "insert into storage.objects (bucket_id, name, metadata) values ('workspace-public', $1, $2)",
            [`${WS_B}/evil-public.pdf`, JSON.stringify({ size: 1 * MB })],
          ),
        Error,
        "row-level security",
      );
      await resetRole(db);
    });

    await t.step("member A can write to their own workspace-public prefix", async () => {
      await actAs(db, "authenticated", MEMBER_A);
      await db.query(
        "insert into storage.objects (bucket_id, name, metadata) values ('workspace-public', $1, $2)",
        [`${WS_A}/my-public.pdf`, JSON.stringify({ size: 1 * MB })],
      );
      await db.query(
        "update storage.objects set metadata = $1 where bucket_id = 'workspace-public' and name = $2",
        [JSON.stringify({ size: 2 * MB }), `${WS_A}/my-public.pdf`],
      );
      await db.query(
        "delete from storage.objects where bucket_id = 'workspace-public' and name = $1",
        [`${WS_A}/my-public.pdf`],
      );
      await resetRole(db);
    });

    await t.step("member INSERT with an uppercase-UUID prefix is rejected by WITH CHECK", async () => {
      await actAs(db, "authenticated", MEMBER_A);
      // WS_A in uppercase. path_first_segment_uuid parses it (case-insensitive)
      // and MEMBER_A is a member of WS_A, so the membership check passes — but
      // the canonical-prefix regex requires lowercase, so the write is rejected.
      const upperA = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
      // First make MEMBER_A a member of the workspace matching that UUID.
      await resetRole(db);
      await db.query("insert into public.workspaces (id, name) values ($1, 'Upper') on conflict (id) do nothing", [upperA.toLowerCase()]);
      await db.query(
        "insert into public.workspace_members (workspace_id, user_id, role, status) values ($1, $2, 'owner', 'active') on conflict do nothing",
        [upperA.toLowerCase(), MEMBER_A],
      );
      await actAs(db, "authenticated", MEMBER_A);

      await assertRejects(
        () =>
          db.query(
            "insert into storage.objects (bucket_id, name, metadata) values ('workspace-private', $1, $2)",
            [`${upperA}/evil-upper.pdf`, JSON.stringify({ size: 1 * MB })],
          ),
        Error,
        "row-level security",
        "uppercase UUID prefix must be rejected by the canonical-prefix WITH CHECK",
      );
      await resetRole(db);
    });

    await t.step("member INSERT with a bare UUID (no slash) is rejected by WITH CHECK", async () => {
      await actAs(db, "authenticated", MEMBER_A);
      // Name is exactly the workspace UUID with no `/` suffix. Membership
      // check passes (path_first_segment_uuid returns the UUID), but the
      // canonical prefix requires a trailing slash.
      await assertRejects(
        () =>
          db.query(
            "insert into storage.objects (bucket_id, name, metadata) values ('workspace-private', $1, $2)",
            [WS_A, JSON.stringify({ size: 1 * MB })],
          ),
        Error,
        "row-level security",
        "bare UUID without slash must be rejected",
      );
      await resetRole(db);
    });

    await t.step("member INSERT with a non-UUID first segment is rejected by WITH CHECK", async () => {
      await actAs(db, "authenticated", MEMBER_A);
      await assertRejects(
        () =>
          db.query(
            "insert into storage.objects (bucket_id, name, metadata) values ('workspace-private', $1, $2)",
            ["not-a-uuid/file.pdf", JSON.stringify({ size: 1 * MB })],
          ),
        Error,
        "row-level security",
      );
      await resetRole(db);
    });

    await t.step("member UPDATE to a noncanonical name is rejected by WITH CHECK", async () => {
      // Seed a canonical object as superuser, then try to rename it to an
      // uppercase-UUID name as the member. The USING side sees the row
      // (membership-based), but the WITH CHECK rejects the new noncanonical name.
      // Set up the uppercase UUID's lowercase-form workspace and membership
      // explicitly (idempotent) so this step does not depend on earlier steps:
      // the membership clause then passes and only the canonical-prefix regex
      // can be what rejects the write.
      const upperA = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
      const lowerA = upperA.toLowerCase();
      await db.query("insert into public.workspaces (id, name) values ($1, 'Upper') on conflict (id) do nothing", [lowerA]);
      await db.query(
        "insert into public.workspace_members (workspace_id, user_id, role, status) values ($1, $2, 'owner', 'active') on conflict do nothing",
        [lowerA, MEMBER_A],
      );
      await seedObject(db, "workspace-private", `${WS_A}/rename-me.pdf`, 1 * MB);
      await actAs(db, "authenticated", MEMBER_A);
      await assertRejects(
        () =>
          db.query(
            "update storage.objects set name = $1 where bucket_id = 'workspace-private' and name = $2",
            [`${upperA}/renamed.pdf`, `${WS_A}/rename-me.pdf`],
          ),
        Error,
        "row-level security",
        "UPDATE to a noncanonical name must be rejected by WITH CHECK",
      );
      await resetRole(db);
      // Clean up.
      await db.query("delete from storage.objects where bucket_id = 'workspace-private' and name = $1", [`${WS_A}/rename-me.pdf`]);
    });

    await t.step("legacy uppercase-UUID objects can still be read and deleted by members", async () => {
      // Seed a legacy object with an uppercase-UUID name as superuser.
      const upperA = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
      const lowerA = upperA.toLowerCase();
      await db.query("insert into public.workspaces (id, name) values ($1, 'Legacy') on conflict (id) do nothing", [lowerA]);
      await db.query(
        "insert into public.workspace_members (workspace_id, user_id, role, status) values ($1, $2, 'owner', 'active') on conflict do nothing",
        [lowerA, MEMBER_A],
      );
      await seedObject(db, "workspace-private", `${upperA}/legacy-file.pdf`, 5 * MB);

      await actAs(db, "authenticated", MEMBER_A);
      // SELECT policy is membership-based (path_first_segment_uuid is
      // case-insensitive), so the member can read the legacy object.
      const rows = await db.query<{ name: string }>(
        "select name from storage.objects where bucket_id = 'workspace-private' and name = $1",
        [`${upperA}/legacy-file.pdf`],
      );
      assertEquals(rows.rows.length, 1, "member can read legacy uppercase-UUID object");

      // DELETE policy is also membership-based, so the member can remove it.
      await db.query(
        "delete from storage.objects where bucket_id = 'workspace-private' and name = $1",
        [`${upperA}/legacy-file.pdf`],
      );
      const after = await db.query<{ name: string }>(
        "select name from storage.objects where bucket_id = 'workspace-private' and name = $1",
        [`${upperA}/legacy-file.pdf`],
      );
      assertEquals(after.rows.length, 0, "member can delete legacy uppercase-UUID object");
      await resetRole(db);
    });

    await t.step("a non-member authenticated user cannot read or write private objects", async () => {
      await actAs(db, "authenticated", OUTSIDER);
      const rows = await db.query<{ name: string }>(
        "select name from storage.objects where bucket_id = 'workspace-private'",
      );
      assertEquals(rows.rows.length, 0, "non-member sees zero private objects");

      await assertRejects(
        () =>
          db.query(
            "insert into storage.objects (bucket_id, name, metadata) values ('workspace-private', $1, $2)",
            [`${WS_A}/outsider.pdf`, JSON.stringify({ size: 1 * MB })],
          ),
        Error,
        "row-level security",
      );
      await resetRole(db);
    });

    await t.step("a non-member authenticated user can still read workspace-public", async () => {
      await actAs(db, "authenticated", OUTSIDER);
      const rows = await db.query<{ name: string }>(
        "select name from storage.objects where bucket_id = 'workspace-public'",
      );
      assertEquals(rows.rows.length, 2, "non-member can read public objects");
      await resetRole(db);
    });

    await t.step("suspended members lose access to their workspace-private objects", async () => {
      // Suspend member A, then verify they can no longer read their own private objects.
      await db.query(
        "update public.workspace_members set status = 'suspended' where workspace_id = $1 and user_id = $2",
        [WS_A, MEMBER_A],
      );
      await actAs(db, "authenticated", MEMBER_A);
      const rows = await db.query<{ name: string }>(
        "select name from storage.objects where bucket_id = 'workspace-private' and name = $1",
        [`${WS_A}/private-a.pdf`],
      );
      assertEquals(rows.rows.length, 0, "suspended member loses private access");
      await resetRole(db);

      // Restore membership for cleanliness.
      await db.query(
        "update public.workspace_members set status = 'active' where workspace_id = $1 and user_id = $2",
        [WS_A, MEMBER_A],
      );
    });
  } finally {
    await db.close();
  }
});
