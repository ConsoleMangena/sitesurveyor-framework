-- 0004_market_expansion.sql — expands the public market (/market):
--   1. category column on marketplace_listings ('instrument' | 'accessory')
--   2. public job posts, survey firms, and training/events directories
--   3. anonymous-read views for each + created_at on the professionals view
-- Run AFTER 0003_seed_demo_market.sql (or via supabase db push). Idempotent.
--
-- Same security posture as 0002: views enumerate columns and are the only
-- anon door; new base tables get RLS enabled with no policies (deny-all)
-- until in-app management features ship.

-- ── 1. Listing category ──

alter table public.marketplace_listings
  add column if not exists category text not null default 'instrument';

-- ── 2a. Public job posts ──

create table if not exists public.market_job_posts (
  id uuid default gen_random_uuid() primary key,
  workspace_id uuid not null references public.workspaces on delete cascade,
  title text not null,
  discipline text not null,
  employment_type text not null default 'contract',
  rate numeric,
  rate_per text,
  currency text not null default 'USD',
  location text not null,
  description text,
  requirements text[],
  latitude double precision,
  longitude double precision,
  is_global boolean not null default false,
  created_at timestamptz default now() not null,
  updated_at timestamptz default now() not null
);
alter table public.market_job_posts enable row level security;

-- ── 2b. Survey firms directory ──

create table if not exists public.market_firms (
  id uuid default gen_random_uuid() primary key,
  workspace_id uuid not null references public.workspaces on delete cascade,
  name text not null,
  services text[] not null default '{}',
  location text not null,
  about text,
  verified boolean not null default false,
  staff_count integer,
  founded_year integer,
  latitude double precision,
  longitude double precision,
  is_global boolean not null default false,
  created_at timestamptz default now() not null
);
alter table public.market_firms enable row level security;

-- ── 2c. Training & certification events ──

create table if not exists public.market_events (
  id uuid default gen_random_uuid() primary key,
  workspace_id uuid not null references public.workspaces on delete cascade,
  title text not null,
  kind text not null default 'course',
  provider text not null,
  starts_at timestamptz not null,
  ends_at timestamptz,
  location text not null,
  price numeric not null default 0,
  currency text not null default 'USD',
  description text,
  certification_body text,
  seats_left integer,
  created_at timestamptz default now() not null
);
alter table public.market_events enable row level security;

-- ── 3. Public views (columns enumerated; nothing sensitive leaks) ──

-- category sits mid-projection, so replace requires a drop (no dependents).
drop view if exists public.public_market_listings cascade;
create view public.public_market_listings as
select
  id,
  name,
  type,
  condition,
  price,
  currency,
  seller,
  location,
  description,
  specs,
  listing_type,
  category,
  latitude,
  longitude,
  created_at
from public.marketplace_listings;

create or replace view public.public_market_professionals as
select
  id,
  name,
  title,
  discipline,
  experience,
  location,
  rate,
  rate_per,
  currency,
  availability,
  rating,
  reviews,
  skills,
  bio,
  certifications,
  latitude,
  longitude,
  created_at
from public.professionals;

create or replace view public.public_market_jobs as
select
  id,
  title,
  discipline,
  employment_type,
  rate,
  rate_per,
  currency,
  location,
  description,
  requirements,
  latitude,
  longitude,
  created_at
from public.market_job_posts;

create or replace view public.public_market_firms as
select
  id,
  name,
  services,
  location,
  about,
  verified,
  staff_count,
  founded_year,
  latitude,
  longitude,
  created_at
from public.market_firms;

create or replace view public.public_market_events as
select
  id,
  title,
  kind,
  provider,
  starts_at,
  ends_at,
  location,
  price,
  currency,
  description,
  certification_body,
  seats_left,
  created_at
from public.market_events;

grant select on public.public_market_listings to anon, authenticated;
grant select on public.public_market_professionals to anon, authenticated;
grant select on public.public_market_jobs to anon, authenticated;
grant select on public.public_market_firms to anon, authenticated;
grant select on public.public_market_events to anon, authenticated;
