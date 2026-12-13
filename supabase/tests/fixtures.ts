/**
 * The database fixture shared by the notification tests: just enough schema for
 * the migrations under test, with `auth.uid()` replaced by a settable GUC so a
 * test can act as a signed-in member.
 *
 * Keep this in step with the tables the notification triggers read; a missing
 * column fails the migration rather than silently skipping a trigger.
 */
export const NOTIFICATION_SCHEMA = `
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
  -- chat_messages as it stood before mentions/commands were added, so the chat
  -- migration has something to alter.
  create table public.chat_messages (
    id uuid primary key default gen_random_uuid(),
    workspace_id uuid not null references public.workspaces(id),
    user_id uuid references public.profiles(id),
    content text not null,
    created_at timestamptz not null default now(),
    edited_at timestamptz
  );
`;
