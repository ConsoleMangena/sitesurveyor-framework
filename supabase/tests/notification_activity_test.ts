import { assertEquals, assertExists } from "jsr:@std/assert@1";
import { PGlite } from "npm:@electric-sql/pglite@0.3.14";

// The notification funnel and the triggers that feed it, exercised against an
// isolated PostgreSQL: no Supabase connection or credentials required.
//
// The fixtures are the minimum each trigger reads. `auth.uid()` is replaced by
// a settable GUC so a test can act as a given member, exactly as a signed-in
// client would.
const MIGRATION = new URL(
  "../migrations/20270103000000_notifications_for_all_activity.sql",
  import.meta.url,
);

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const WORKSPACE = id(1);
const OWNER = id(101);
const TECH = id(102);
const VIEWER = id(103);
const OUTSIDER = id(104);

const SCHEMA = `
  create role anon;
  create role authenticated;
  create role service_role;

  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('test.uid', true), '')::uuid
  $$;

  create type public.workspace_member_role as enum
    ('owner', 'admin', 'ops_manager', 'finance', 'sales', 'technician', 'viewer');
  create type public.workspace_member_status as enum ('active', 'invited', 'suspended', 'pending');
  create type public.notification_status as enum ('unread', 'read', 'archived');
  create type public.invoice_status as enum ('draft', 'sent', 'paid', 'overdue', 'cancelled');
  create type public.quote_status as enum ('draft', 'sent', 'accepted', 'rejected', 'expired');
  create type public.project_status as enum ('draft', 'active', 'completed', 'on_hold', 'archived');

  create table public.workspaces (id uuid primary key, name text);
  create table public.profiles (
    id uuid primary key,
    full_name text,
    email text,
    is_platform_admin boolean not null default false,
    deletion_requested_at timestamptz
  );
  create table public.workspace_members (
    id uuid primary key,
    workspace_id uuid not null references public.workspaces(id),
    user_id uuid not null references public.profiles(id),
    role public.workspace_member_role not null,
    status public.workspace_member_status not null
  );
  create table public.notifications (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid not null references public.workspaces(id),
    user_id uuid not null references public.profiles(id),
    actor_id uuid,
    title text not null,
    body text,
    metadata jsonb not null default '{}'::jsonb,
    status public.notification_status not null default 'unread',
    created_at timestamptz not null default now()
  );
  create table public.survey_runs (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid not null references public.workspaces(id),
    kind text,
    status text not null default 'queued',
    error_message text
  );
  create table public.survey_deliverables (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid not null references public.workspaces(id),
    run_id uuid,
    kind text
  );
  create table public.invoices (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid not null references public.workspaces(id),
    invoice_number text,
    status public.invoice_status not null default 'draft',
    total numeric,
    currency_code text
  );
  create table public.payments (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid not null references public.workspaces(id),
    invoice_id uuid,
    amount numeric,
    payment_method text,
    reference text
  );
  create table public.projects (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid not null references public.workspaces(id),
    name text,
    status public.project_status not null default 'draft'
  );
  create table public.workspace_invitations (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid not null references public.workspaces(id),
    email text,
    role public.workspace_member_role not null default 'technician'
  );
  create table public.quotes (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid not null references public.workspaces(id),
    quote_number text,
    status public.quote_status not null default 'draft',
    total numeric,
    currency_code text
  );
  create table public.organizations (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid not null references public.workspaces(id),
    name text
  );
  create table public.workspace_storage_purchases (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid not null references public.workspaces(id),
    storage_mb integer
  );
  create table public.workspace_pesepay_transactions (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid not null references public.workspaces(id),
    kind text,
    amount numeric,
    currency_code text,
    credit_amount bigint,
    status text not null default 'pending'
  );
  create table public.workspace_settings (
    workspace_id uuid primary key references public.workspaces(id),
    settings jsonb not null default '{}'::jsonb
  );
`;

interface Db {
  exec: (sql: string) => Promise<unknown>;
  query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
}

interface InboxRow {
  workspace_id: string;
  user_id: string;
  title: string;
  body: string | null;
  metadata: Record<string, unknown>;
}

async function actAs(db: Db, userId: string | null) {
  await db.exec(`set test.uid = '${userId ?? ""}'`);
}

/** Start a step from a clean inbox and audit log: the seed itself notifies. */
async function reset(db: Db) {
  await db.exec("delete from public.notifications; delete from audit.activity_log;");
}

async function inbox(db: Db): Promise<InboxRow[]> {
  const { rows } = await db.query<InboxRow>(
    "select workspace_id, user_id, title, body, metadata from public.notifications order by created_at, title",
  );
  return rows;
}

async function kindsFor(db: Db, userId: string) {
  return (await inbox(db)).filter((row) => row.user_id === userId).map((row) => row.metadata.type);
}

Deno.test("notifications follow every recorded activity", async (t) => {
  const db = new PGlite();
  const migration = await Deno.readTextFile(MIGRATION);
  try {
    await db.exec(SCHEMA);
    await db.exec(migration);

    await db.query("insert into public.workspaces values ($1, 'Harare')", [WORKSPACE]);
    for (const [userId, name] of [
      [OWNER, "Tariro Owner"],
      [TECH, "Blessing Technician"],
      [VIEWER, "Rudo Viewer"],
      [OUTSIDER, "Nobody Else"],
    ] as const) {
      await db.query("insert into public.profiles (id, full_name, email) values ($1, $2, $3)", [
        userId,
        name,
        `${userId.slice(-3)}@example.com`,
      ]);
    }
    await db.query(
      "insert into public.workspace_members (id, workspace_id, user_id, role, status) values" +
        " ($1, $2, $3, 'owner', 'active'), ($4, $2, $5, 'technician', 'active')," +
        " ($6, $2, $7, 'viewer', 'active')",
      [id(201), WORKSPACE, OWNER, id(202), TECH, id(203), VIEWER],
    );

    await t.step("a survey run notifies the members who did not queue it", async () => {
      await reset(db);
      await actAs(db, TECH);
      await db.query(
        "insert into public.survey_runs (id, workspace_id, kind, status) values ($1, $2, 'sentinel2', 'queued')",
        [id(301), WORKSPACE],
      );
      assertEquals(await kindsFor(db, OWNER), ["survey_run_created"]);
      assertEquals(await kindsFor(db, VIEWER), ["survey_run_created"]);
      assertEquals(await kindsFor(db, TECH), [], "the actor is not notified of their own action");
    });

    await t.step("finishing it notifies once, and only on the transition", async () => {
      await actAs(db, null);
      await db.query("update public.survey_runs set status = 'completed' where id = $1", [id(301)]);
      await db.query("update public.survey_runs set status = 'completed' where id = $1", [id(301)]);
      assertEquals(await kindsFor(db, OWNER), ["survey_run_created", "survey_run_completed"]);
    });

    await t.step("a failure carries the engine's reason", async () => {
      await reset(db);
      await db.query(
        "insert into public.survey_runs (id, workspace_id, kind, status) values ($1, $2, 'icesat2', 'queued')",
        [id(302), WORKSPACE],
      );
      await db.query(
        "update public.survey_runs set status = 'failed', error_message = 'WCS timed out' where id = $1",
        [id(302)],
      );
      const failed = (await inbox(db)).filter((row) => row.metadata.type === "survey_run_failed");
      assertEquals(failed.length, 3);
      assertEquals(failed[0]!.body, "WCS timed out");
    });

    await t.step("a deliverable is announced once it exists", async () => {
      await reset(db);
      await db.query(
        "insert into public.survey_deliverables (workspace_id, run_id, kind) values ($1, $2, 'sketch')",
        [WORKSPACE, id(302)],
      );
      assertEquals(await kindsFor(db, TECH), ["deliverable_ready"]);
      assertEquals((await inbox(db))[0]!.body, "sketch is ready to download from the workbench files.");
    });

    await t.step("money and paperwork reach the inbox", async () => {
      await reset(db);
      await actAs(db, OWNER);
      await db.query(
        "insert into public.invoices (id, workspace_id, invoice_number, status, total, currency_code)" +
          " values ($1, $2, 'INV-7', 'draft', 240.50, 'USD')",
        [id(401), WORKSPACE],
      );
      assertEquals(await kindsFor(db, VIEWER), [], "a draft invoice is not an event");

      await db.query("update public.invoices set status = 'paid' where id = $1", [id(401)]);
      await db.query(
        "insert into public.payments (workspace_id, invoice_id, amount, payment_method, reference)" +
          " values ($1, $2, 240.50, 'card', 'PSP-1')",
        [WORKSPACE, id(401)],
      );
      const types = await kindsFor(db, VIEWER);
      assertEquals(types, ["invoice_paid", "payment_recorded"]);
      const rows = await inbox(db);
      assertEquals(rows.find((row) => row.metadata.type === "invoice_paid")?.body, "INV-7 for 240.50 USD is paid.");
      assertEquals(
        rows.find((row) => row.metadata.type === "payment_recorded")?.body,
        "240.50 card was recorded (ref PSP-1).",
      );
    });

    await t.step("a role change tells the team", async () => {
      await reset(db);
      await actAs(db, OWNER);
      await db.query("update public.workspace_members set role = 'finance' where id = $1", [id(203)]);
      const rows = (await inbox(db)).filter((row) => row.metadata.type === "member_role_changed");
      assertEquals(rows.length, 2, "the engineer and the promoted viewer, not the owner");
      assertEquals(rows.map((row) => row.user_id).sort(), [TECH, VIEWER].sort());
      assertEquals(rows[0]!.body, "Rudo Viewer is now finance (was viewer).");
    });

    await t.step("removing a teammate is announced", async () => {
      await reset(db);
      await db.query("insert into public.profiles (id, full_name) values ($1, 'Tendai Leaving')", [id(106)]);
      await db.query(
        "insert into public.workspace_members (id, workspace_id, user_id, role, status) values ($1, $2, $3, 'viewer', 'active')",
        [id(206), WORKSPACE, id(106)],
      );
      await reset(db);
      await actAs(db, OWNER);
      await db.query("delete from public.workspace_members where id = $1", [id(206)]);
      const rows = (await inbox(db)).filter((row) => row.metadata.type === "member_removed");
      assertEquals(rows.length, 2, "the remaining engineer and viewer");
      assertEquals(rows[0]!.body, "Tendai Leaving was removed from the workspace.");
    });

    await t.step("projects, clients, storage, quotes and credits", async () => {
      await reset(db);
      await actAs(db, null);
      await db.query("insert into public.projects (workspace_id, name, status) values ($1, 'Msasa survey', 'draft')", [WORKSPACE]);
      await db.query("update public.projects set status = 'active' where name = 'Msasa survey'");
      await db.query("insert into public.organizations (workspace_id, name) values ($1, 'Delta Corp')", [WORKSPACE]);
      await db.query("insert into public.workspace_storage_purchases (workspace_id, storage_mb) values ($1, 5120)", [WORKSPACE]);
      await db.query(
        "insert into public.quotes (workspace_id, quote_number, status, total, currency_code)" +
          " values ($1, 'Q-9', 'sent', 90, 'USD')",
        [WORKSPACE],
      );
      await db.query(
        "insert into public.workspace_pesepay_transactions (workspace_id, kind, amount, currency_code, credit_amount, status)" +
          " values ($1, 'credits', 20, 'USD', 500, 'pending')",
        [WORKSPACE],
      );
      await db.query("update public.workspace_pesepay_transactions set status = 'completed'");

      const types = await kindsFor(db, OWNER);
      for (const expected of [
        "project_created",
        "project_status_changed",
        "client_added",
        "storage_purchased",
        "quote_sent",
        "payment_completed",
      ]) {
        assertEquals(types.includes(expected), true, `${expected} should be in the inbox`);
      }
      const credits = (await inbox(db)).find((row) => row.metadata.type === "payment_completed");
      assertEquals(credits?.body, "Your credits of 20 USD went through and 500 credits.");
      assertEquals(credits?.metadata.view, "billing");
    });

    await t.step("a workspace can switch project updates off, and still keep the record", async () => {
      await reset(db);
      await db.query(
        "insert into public.workspace_settings (workspace_id, settings) values ($1, '{\"notify_project_updates\": false}'::jsonb)",
        [WORKSPACE],
      );
      await actAs(db, null);
      await db.query(
        "insert into public.projects (workspace_id, name, status) values ($1, 'Quiet project', 'draft')",
        [WORKSPACE],
      );
      assertEquals(
        (await inbox(db)).filter((row) => row.metadata.type === "project_created").length,
        0,
        "the switch stops the notification",
      );
      const audited = await db.query<{ c: number }>(
        "select count(*)::int as c from audit.activity_log where action = 'project_created'",
      );
      assertEquals(audited.rows[0]!.c, 1, "the activity is still recorded");

      await db.query("insert into public.organizations (workspace_id, name) values ($1, 'Still notified')", [WORKSPACE]);
      assertEquals(
        (await inbox(db)).some((row) => row.metadata.type === "client_added"),
        true,
        "other activity is unaffected",
      );
      await db.exec("delete from public.workspace_settings");
    });

    await t.step("invitations go to the people who can act on them", async () => {
      await reset(db);
      await actAs(db, TECH);
      await db.query(
        "insert into public.workspace_invitations (workspace_id, email, role) values ($1, 'new@example.com', 'technician')",
        [WORKSPACE],
      );
      const rows = (await inbox(db)).filter((row) => row.metadata.type === "member_invited");
      assertEquals(rows.map((row) => row.user_id), [OWNER]);
      assertEquals(rows[0]!.body, "new@example.com was invited as technician.");
    });

    await t.step("account events are addressed to the account", async () => {
      await reset(db);
      await actAs(db, null);
      await db.query("update public.profiles set is_platform_admin = true where id = $1", [VIEWER]);
      await db.query("update public.profiles set deletion_requested_at = now() where id = $1", [TECH]);
      const admin = (await inbox(db)).filter((row) => row.metadata.type === "account_admin_granted");
      assertEquals(admin.map((row) => row.user_id), [VIEWER]);
      const deletion = (await inbox(db)).filter((row) => row.metadata.type === "account_deletion_requested");
      assertEquals(deletion.map((row) => row.user_id), [TECH]);
    });

    await t.step("the same event cannot be repeated inside a minute", async () => {
      await reset(db);
      await actAs(db, null);
      const call = `select public.notify_activity($1, 'client_added', 'Client added', 'again', '{"view":"contacts"}'::jsonb, 'organizations', $2)`;
      const first = await db.query<{ notify_activity: number }>(call, [WORKSPACE, id(901)]);
      const second = await db.query<{ notify_activity: number }>(call, [WORKSPACE, id(901)]);
      assertEquals(first.rows[0]!.notify_activity, 3);
      assertEquals(second.rows[0]!.notify_activity, 0);
    });

    await t.step("members of another workspace are never notified", async () => {
      await reset(db);
      await db.query("insert into public.workspaces values ($1, 'Bulawayo')", [id(2)]);
      await db.query(
        "insert into public.workspace_members (id, workspace_id, user_id, role, status) values ($1, $2, $3, 'owner', 'active')",
        [id(204), id(2), OUTSIDER],
      );
      await actAs(db, null);
      await db.query("insert into public.organizations (workspace_id, name) values ($1, 'Other client')", [id(2)]);
      const outside = (await inbox(db)).filter((row) => row.user_id === OUTSIDER);
      assertEquals(outside.map((row) => row.metadata.type), ["member_joined", "client_added"]);
      assertEquals(outside.every((row) => row.workspace_id === id(2)), true);
    });

    await t.step("every event is in the audit log", async () => {
      await reset(db);
      await actAs(db, null);
      await db.query("insert into public.organizations (workspace_id, name) values ($1, 'Audited')", [WORKSPACE]);
      const { rows } = await db.query<{ action: string; entity_table: string; entity_id: string }>(
        "select action, entity_table, entity_id from audit.activity_log order by id",
      );
      assertEquals(rows.length, 1, "one audit row per event, not per recipient");
      assertEquals(rows[0]!.action, "client_added");
      assertEquals(rows[0]!.entity_table, "organizations");
      assertExists(rows[0]!.entity_id);
    });

    await t.step("a broken recipient cannot fail the write that fired it", async () => {
      await reset(db);
      await actAs(db, null);
      // A recipient that does not exist violates the notifications foreign key,
      // which is the kind of failure that must not roll back the statement.
      const safe = await db.query<{ notify_activity_safe: number }>(
        `select public.notify_activity_safe($1, 'client_added', 'Client added', 'body', '{}'::jsonb, 'organizations', $2, array[$3]::uuid[], null, false)`,
        [WORKSPACE, id(902), id(999)],
      );
      assertEquals(safe.rows[0]!.notify_activity_safe, 0);
      await db.query("insert into public.organizations (workspace_id, name) values ($1, 'Survives')", [WORKSPACE]);
      const { rows } = await db.query<{ name: string }>("select name from public.organizations order by name");
      assertEquals(rows.map((row) => row.name).includes("Survives"), true);
      assertEquals((await kindsFor(db, OWNER)).includes("client_added"), true);
    });
  } finally {
    await db.close();
  }
});
