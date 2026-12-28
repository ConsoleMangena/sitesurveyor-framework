import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { PGlite } from "npm:@electric-sql/pglite@0.3.14";

// Preflight guard and policy name-reuse tests for the all-bucket quota
// migration.
//
// The guard rejects ANY storage.objects policy whose name is not in the
// 21-name allowlist — not just policies that reference the covered buckets.
// This is deliberate: a broad `using (true)` policy never names a bucket, so
// filtering by bucket reference would miss it. The cost is that any legitimate
// out-of-band policy on storage.objects must be reviewed and either added to
// the allowlist (with its definition declared in the migration) or dropped
// before this migration can apply.
//
// The name-reuse regression test proves that a broad policy reusing a known
// allowlisted name is replaced with the correct definition, because all 21
// policies are drop/recreated declaratively.
const MIGRATION = new URL(
  "../migrations/20270108000000_workspace_storage_quota_all_buckets.sql",
  import.meta.url,
);

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const WS_A = id(1);

// Minimal schema — just enough for the guard to run and for the migration to
// reach the policy-creation step if the guard passes.
const SCHEMA = `
  create role anon;
  create role authenticated;
  create role service_role;

  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
  create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;

  create schema storage;
  create table storage.buckets (id text primary key, name text not null, public boolean not null default false);
  create table storage.objects (
    id uuid primary key default gen_random_uuid(),
    bucket_id text not null references storage.buckets(id),
    name text not null,
    metadata jsonb,
    unique (bucket_id, name)
  );

  create table public.workspaces (id uuid primary key, name text, storage_limit_mb integer not null default 500);
  create table public.profiles (id uuid primary key, full_name text);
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
  declare first_segment text;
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
  returns bigint language sql stable security definer set search_path = public as $$
    select (coalesce((select w.storage_limit_mb from public.workspaces w where w.id = p_workspace_id), 0)::bigint) * 1048576;
  $$;

  -- The four buckets created by earlier migrations. This migration creates
  -- workspace-private and workspace-public itself.
  insert into storage.buckets (id, name, public) values
    ('portfolio-media', 'portfolio-media', true),
    ('asset-media', 'asset-media', true),
    ('survey-deliverables', 'survey-deliverables', false),
    ('workspace-artifacts', 'workspace-artifacts', false);

  alter table storage.objects enable row level security;
`;

const ALL_21_POLICIES = [
  "workspace_private_member_select",
  "workspace_private_member_insert",
  "workspace_private_member_update",
  "workspace_private_member_delete",
  "workspace_public_read",
  "workspace_public_member_insert",
  "workspace_public_member_update",
  "workspace_public_member_delete",
  "portfolio_media_public_read",
  "portfolio_media_member_insert",
  "portfolio_media_member_update",
  "portfolio_media_member_delete",
  "asset_media_public_read",
  "asset_media_member_insert",
  "asset_media_member_update",
  "asset_media_member_delete",
  "survey_deliverables_member_read",
  "survey_deliverables_member_delete",
  "workspace_artifacts_member_read",
  "workspace_artifacts_member_write",
  "workspace_artifacts_member_overwrite",
];

interface Db {
  exec: (sql: string) => Promise<unknown>;
  query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
}

Deno.test("preflight guard and policy name-reuse", async (t) => {
  const migration = await Deno.readTextFile(MIGRATION);

  await t.step("a broad dashboard-style policy blocks the migration", async () => {
    const db = new PGlite();
    try {
      await db.exec(SCHEMA);
      await db.exec(`
        create policy "dashboardBroadAccess" on storage.objects
          for select to authenticated
          using (bucket_id = 'workspace-private' or bucket_id = 'workspace-public');
      `);
      await assertRejects(() => db.exec(migration), Error, "dashboardBroadAccess");
    } finally {
      await db.close();
    }
  });

  await t.step("a using(true) policy that names no bucket also blocks", async () => {
    const db = new PGlite();
    try {
      await db.exec(SCHEMA);
      await db.exec(`
        create policy "broadNoBucketRef" on storage.objects
          for all to authenticated using (true) with check (true);
      `);
      await assertRejects(() => db.exec(migration), Error, "broadNoBucketRef");
    } finally {
      await db.close();
    }
  });

  await t.step("any unknown policy name blocks, even on an unrelated bucket", async () => {
    const db = new PGlite();
    try {
      await db.exec(SCHEMA);
      await db.exec(`
        create policy "unrelatedBucketPolicy" on storage.objects
          for select to authenticated
          using (bucket_id = 'some-other-bucket');
      `);
      // The guard checks ALL storage.objects policies, not just those
      // referencing covered buckets. An unknown name on any bucket blocks.
      await assertRejects(() => db.exec(migration), Error, "unrelatedBucketPolicy");
    } finally {
      await db.close();
    }
  });

  await t.step("name-reuse: a broad policy reusing portfolio_media_public_read is replaced", async () => {
    const db = new PGlite();
    try {
      await db.exec(SCHEMA);
      // Simulate an out-of-band broad policy that reuses a known allowlisted
      // name. The guard allowlists the name, so it does not block — but the
      // migration drop/recreates ALL 21 policies, so the broad definition is
      // replaced with the correct bucket-scoped one.
      await db.exec(`
        create policy "portfolio_media_public_read" on storage.objects
          for select to anon, authenticated using (true);
      `);
      await db.exec(migration);

      const policies = await db.query<{ policyname: string; qual: string | null }>(
        "select policyname, qual from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'portfolio_media_public_read'",
      );
      assertEquals(policies.rows.length, 1, "policy exists after migration");
      const qual = policies.rows[0]!.qual ?? "";
      assertEquals(qual.includes("portfolio-media"), true, "qual is scoped to portfolio-media bucket");
      assertEquals(qual.includes("true"), false, "qual is NOT the broad using(true)");
    } finally {
      await db.close();
    }
  });

  await t.step("name-reuse: a broad policy reusing workspace_private_member_select is replaced", async () => {
    const db = new PGlite();
    try {
      await db.exec(SCHEMA);
      await db.exec(`
        create policy "workspace_private_member_select" on storage.objects
          for select to authenticated using (true);
      `);
      await db.exec(migration);

      const policies = await db.query<{ qual: string | null }>(
        "select qual from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'workspace_private_member_select'",
      );
      const qual = policies.rows[0]!.qual ?? "";
      assertEquals(qual.includes("workspace-private"), true, "qual is scoped to workspace-private");
      assertEquals(qual.includes("is_workspace_member"), true, "qual includes membership check");
    } finally {
      await db.close();
    }
  });

  await t.step("the migration is idempotent: all 21 policies survive a re-run", async () => {
    const db = new PGlite();
    try {
      await db.exec(SCHEMA);
      await db.exec(migration);
      await db.exec(migration);
      const policies = await db.query<{ policyname: string }>(
        "select policyname from pg_policies where schemaname = 'storage' and tablename = 'objects' order by policyname",
      );
      assertEquals(policies.rows.length, 21, "exactly 21 policies after re-run");
      const names = policies.rows.map((r) => r.policyname);
      for (const expected of ALL_21_POLICIES) {
        assertEquals(names.includes(expected), true, `policy ${expected} exists`);
      }
    } finally {
      await db.close();
    }
  });

  await t.step("the error message includes manual remediation guidance", async () => {
    const db = new PGlite();
    try {
      await db.exec(SCHEMA);
      await db.exec(`
        create policy "mysteryPolicy" on storage.objects
          for all to authenticated
          using (bucket_id = 'workspace-private')
          with check (bucket_id = 'workspace-private');
      `);
      try {
        await db.exec(migration);
        throw new Error("migration should have been blocked");
      } catch (e) {
        const msg = (e as Error).message;
        assertEquals(msg.includes("mysteryPolicy"), true, "error names the unknown policy");
        assertEquals(msg.includes("Manual review required"), true, "error requests manual review");
        assertEquals(msg.includes("Drop or narrow"), true, "error gives remediation guidance");
      }
    } finally {
      await db.close();
    }
  });
});
