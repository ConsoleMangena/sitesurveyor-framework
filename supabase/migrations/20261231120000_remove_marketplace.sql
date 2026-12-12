-- Remove the marketplace completely: the published market registry (listings,
-- firms, professionals served anonymously, jobs and events), the listing
-- commerce around it (orders, requests, price history, reviews), the workspace
-- seller wallet, the admin RPCs that moderated it, and the anonymous concierge
-- that read it.
--
-- The registry was an open supply-and-demand board layered on the workspace. It
-- is retired. The drop order is load-bearing: the public views go first, because
-- each one reads the tables below and a plain table drop would take them
-- silently; a published table cannot be dropped at all, so realtime membership
-- goes next; the tables follow, which is what releases their trigger functions;
-- and only then the functions. Nothing outside these objects holds a foreign key
-- into them; every key in the module points outward to workspaces, assets,
-- auth.users or professionals.

-- ── Views ────────────────────────────────────────────────────────────────
-- public_market_professionals and public_market_portfolio_items read the
-- surviving professionals and portfolio_items tables, but they joined
-- market_reviews and market_favorites to publish ratings and saves to anonymous
-- visitors. That directory was part of the market; the workspace reads the base
-- tables directly.
drop view if exists public.market_reaction_counts;
drop view if exists public.public_market_reviews;
drop view if exists public.public_market_listings;
drop view if exists public.public_market_jobs;
drop view if exists public.public_market_firms;
drop view if exists public.public_market_events;
drop view if exists public.public_market_professionals;
drop view if exists public.public_market_portfolio_items;

-- ── Realtime ──────────────────────────────────────────────────────────────
-- No migration ever added a marketplace table to a publication, but a hosted
-- project may have done it from the dashboard, and a table that is still
-- published cannot be dropped. Remove the membership when the publication
-- exists and holds any of these tables.
do $$
declare
  tbl text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    for tbl in
      select format('%I.%I', schemaname, tablename)
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename in (
          'market_events',
          'market_favorites',
          'market_firms',
          'market_inquiries',
          'market_job_posts',
          'market_reactions',
          'market_reviews',
          'market_saved_searches',
          'marketplace_listings',
          'marketplace_listing_price_history',
          'marketplace_listing_reviews',
          'marketplace_orders',
          'marketplace_requests'
        )
    loop
      execute format('alter publication supabase_realtime drop table %s', tbl);
    end loop;
  end if;
end $$;

-- ── Tables ────────────────────────────────────────────────────────────────
-- Policies, grants, indexes and trigger bindings die with the tables. Orders go
-- before listings so the sale listing key never blocks the drop.
drop table if exists public.marketplace_listing_reviews cascade;
drop table if exists public.marketplace_orders cascade;
drop table if exists public.marketplace_requests cascade;
drop table if exists public.marketplace_listing_price_history cascade;
drop table if exists public.marketplace_listings cascade;
drop table if exists public.market_reactions cascade;
drop table if exists public.market_saved_searches cascade;
drop table if exists public.market_reviews cascade;
drop table if exists public.market_inquiries cascade;
drop table if exists public.market_favorites cascade;
drop table if exists public.market_job_posts cascade;
drop table if exists public.market_firms cascade;
drop table if exists public.market_events cascade;

-- ── Functions ─────────────────────────────────────────────────────────────
-- Dropped by name through pg_proc so every overload goes without the drop
-- having to restate each signature. market_listing_payout had an earlier
-- two-column overload that was already replaced, and is_listing_seller sits
-- with the generic predicates rather than with the market names.
do $$
declare
  sig text;
begin
  for sig in
    select p.oid::regprocedure::text
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in (
        'admin_set_inquiry_status',
        'admin_set_order_payment_status',
        'guard_marketplace_order_status',
        'is_listing_seller',
        'market_create_order',
        'market_item_workspace',
        'market_listing_payout',
        'market_order_attach_signature',
        'market_order_cancel',
        'notify_saved_searches',
        'record_listing_price_change',
        'update_marketplace_wallet'
      )
  loop
    execute format('drop function if exists %s', sig);
  end loop;
end $$;

-- ── Columns on surviving tables ───────────────────────────────────────────
-- The seller payout address existed only so listing payouts could resolve a
-- wallet; billing and payments use their own wallet tables.
alter table if exists public.workspaces
  drop column if exists marketplace_wallet_address;

-- ── Admin row counters ────────────────────────────────────────────────────
-- admin_platform_table_counts() counted five marketplace tables, and has also
-- been counting transport_bookings since 20261228000000 removed that module, so
-- the ops page has been failing on this function. Replace it with the surviving
-- rows only.
create or replace function public.admin_platform_table_counts()
returns table(table_name text, row_count bigint)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Platform administrator access required';
  end if;

  return query
  select * from (
    select 'profiles'::text, count(*) from public.profiles
    union all select 'workspaces', count(*) from public.workspaces
    union all select 'workspace_members', count(*) from public.workspace_members
    union all select 'workspace_ai_credit_accounts', count(*) from public.workspace_ai_credit_accounts
    union all select 'workspace_ai_credit_transactions', count(*) from public.workspace_ai_credit_transactions
    union all select 'workspace_pesepay_transactions', count(*) from public.workspace_pesepay_transactions
    union all select 'invoices', count(*) from public.invoices
    union all select 'payments', count(*) from public.payments
    union all select 'survey_runs', count(*) from public.survey_runs
    union all select 'notifications', count(*) from public.notifications
    union all select 'academy_courses', count(*) from public.academy_courses
    union all select 'audit.activity_log', count(*) from audit.activity_log
  ) t;
end;
$$;

grant execute on function public.admin_platform_table_counts() to authenticated;
