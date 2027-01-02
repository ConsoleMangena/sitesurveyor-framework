-- ── The Find directory ───────────────────────────────────────
--
-- find.sitesurveyor.tech was a static page: cards typed into a build, a
-- "publish your profile" button that posted nowhere, and a sign-in form on a
-- different origin from the portal. The page is a signed-in route now
-- (sitesurveyor.tech/find), so the rows it lists are read with the reader's own
-- token, and what a reader may see is the view's column list rather than a
-- policy on the table underneath. The old hostname redirects here; nothing on
-- the static page is carried over.
--
-- Two things are listed:
--
--   * professionals — a working profile, published by its owner. `is_listed` is
--     the owner's switch and `listed_at` records when they last published it, so
--     the freshest listings rank first and an owner who takes theirs down leaves
--     a null behind rather than a stale date to sort by.
--   * asset_listings — an asset offered for hire or for sale. This is new: the
--     portal knew what an asset was worth to its owner, and had no way to say
--     "this total station is available in April".
--
-- Both halves are read through a view rather than through a wider table policy,
-- for the same reason: a row policy grants the whole row.
--
--   * An asset row is workspace-scoped, so a browser-side join from another
--     workspace's listing returns the listing with no asset to draw, and the
--     failure looks like missing data instead of a permission boundary.
--   * A professional's row carries `latitude` and `longitude` — for a sole
--     trader, usually their home. A card shows the city, the country and how far
--     they will travel; it never shows the point. Listing a profile is consent to
--     be found, not consent to publish a precise location, so the directory view
--     has no coordinate column at all.
--
-- So the asset view carries no purchase cost and the professional view carries no
-- coordinates: a column that is not there cannot be leaked by a later grant.

-- ── Professionals: the owner's switch ────────────────────────

alter table public.professionals
  add column if not exists is_listed boolean not null default false,
  add column if not exists listed_at timestamptz;

-- The first cut of this migration gave the directory a table policy instead:
-- `professionals_select_listed`, `using (is_listed = true)`, so any signed-in
-- account could read a published profile. That policy is why this view exists.
-- A row policy grants the whole row, and the row carries `latitude` and
-- `longitude`; there is no row-level rule that admits a listing while withholding
-- two of its columns. "Confirm a listing exists" and "read its coordinates" are
-- the same permission in RLS, so the policy is dropped rather than narrowed, and
-- the projection lives in public.find_professionals below.
drop policy if exists "professionals_select_listed" on public.professionals;

-- The directory's default order, as an index that carries published rows only:
-- the read path never sorts an unlisted profile, and most profiles stay unlisted,
-- so the partial index is a fraction of the table. The view reads through it.
create index if not exists professionals_listed_idx
  on public.professionals (is_verified desc, rating desc nulls last, listed_at desc)
  where is_listed;

-- One path this migration does not close, because it belongs to another feature:
-- `professionals_select_member` (base schema) also admits any row with
-- `is_global`, in full, and the profile editor marks every profile it saves
-- `is_global`. That arm predates this work and other screens read through it, so
-- the same coordinates are still reachable from the base table for those rows.
-- Fixing it means deciding what `is_global` is for, which is not this migration's
-- call.

-- ── Asset listings ───────────────────────────────────────────

-- hire — the asset stays with its owner and is offered for a period;
-- sale — the asset is offered outright.
do $$
begin
  create type public.asset_listing_mode as enum ('hire', 'sale');
exception when duplicate_object then
  null;
end $$;

create table if not exists public.asset_listings (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  asset_id uuid not null references public.assets (id) on delete cascade,
  mode public.asset_listing_mode not null,
  price numeric(12, 2) not null check (price >= 0),
  -- Kept per row rather than read from the asset or the workspace: an owner may
  -- quote a hire rate in the currency they invoice in, and a listing outlives
  -- the exchange rate that made it look round.
  currency text not null default 'USD',
  terms text,
  -- A withdrawn listing keeps its row. Taking an offer down is not a reason to
  -- forget what was offered, and the unique key below would otherwise let the
  -- same offer come back as a second row under a fresh id.
  is_listed boolean not null default true,
  -- The client never sends this; a listing is published by a signed-in member of
  -- the workspace, so their own id is the only truthful value available.
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- One listing per asset per mode: the same instrument can be offered for hire
  -- and for sale at once, but not twice for hire, so the publish button is an
  -- upsert on this key.
  unique (asset_id, mode)
);

create index if not exists asset_listings_workspace_idx
  on public.asset_listings (workspace_id, created_at desc);

drop trigger if exists asset_listings_updated_at on public.asset_listings;
create trigger asset_listings_updated_at
  before update on public.asset_listings
  for each row execute function public.set_updated_at();

alter table public.asset_listings enable row level security;

-- The owner's side of the page. Publishing, pricing and withdrawing are all
-- member acts, and the check is on the workspace the row claims rather than on
-- the asset's, so a row cannot be written into a workspace its author does not
-- belong to.
drop policy if exists "asset_listings_insert_member" on public.asset_listings;
create policy "asset_listings_insert_member"
  on public.asset_listings for insert
  to authenticated
  with check (public.is_workspace_member(workspace_id));

drop policy if exists "asset_listings_update_member" on public.asset_listings;
create policy "asset_listings_update_member"
  on public.asset_listings for update
  to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));

drop policy if exists "asset_listings_delete_member" on public.asset_listings;
create policy "asset_listings_delete_member"
  on public.asset_listings for delete
  to authenticated
  using (public.is_workspace_member(workspace_id));

-- The reader's side, in two policies that mirror the professionals ones: a
-- workspace's members read everything it has offered, withdrawn or not (the
-- Asset Management screen has to show a listing it took down), and any other
-- signed-in account reads only what is still listed. The view below is what the
-- directory actually reads; this pair keeps a direct table read from being wider
-- than the directory.
drop policy if exists "asset_listings_select_member" on public.asset_listings;
create policy "asset_listings_select_member"
  on public.asset_listings for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

drop policy if exists "asset_listings_select_listed" on public.asset_listings;
create policy "asset_listings_select_listed"
  on public.asset_listings for select
  to authenticated
  using (is_listed);

grant select, insert, update, delete on public.asset_listings to authenticated;
revoke all on public.asset_listings from anon;

-- ── The read path ────────────────────────────────────────────

-- The professionals directory, as a view rather than as a table policy.
--
-- `security_invoker = false` lets a signed-in reader see another workspace's
-- published profile without any policy on the base table admitting the row. What
-- travels is this column list and nothing else — no `latitude`, no `longitude`,
-- no `workspace_id`. Coordinates are absent rather than filtered out because a
-- filtered column is one `select *` away from being readable again: whatever a
-- later grant or policy does to `professionals`, it cannot add a column here.
create or replace view public.find_professionals
with (security_invoker = false) as
select
  id,
  name,
  title,
  discipline,
  skills,
  bio,
  availability,
  experience,
  is_remote,
  travel_radius_km,
  city,
  country,
  location,
  rate,
  rate_per,
  currency,
  is_verified,
  rating,
  reviews,
  languages,
  certifications,
  avatar_path,
  banner_path,
  listed_at,
  created_at
from public.professionals
where is_listed;

-- `security_invoker = false` is the whole point here too: as its owner the view
-- joins `assets` without the reader's RLS cutting the asset half out. The row
-- count is still bounded by the WHERE clause, and the column list is the contract
-- — the asset's cost fields are absent from it, not merely filtered.
create or replace view public.find_asset_listings
with (security_invoker = false) as
select
  l.id,
  l.workspace_id,
  l.asset_id,
  l.mode,
  l.price,
  l.currency,
  l.terms,
  l.is_listed,
  l.created_by,
  l.created_at,
  l.updated_at,
  a.name as asset_name,
  a.kind as asset_kind,
  a.make as asset_make,
  a.model as asset_model,
  a.category as asset_category,
  a.photos as asset_photos,
  a.serial_number as asset_serial_number,
  a.current_value as asset_current_value
from public.asset_listings l
join public.assets a on a.id = l.asset_id
where l.is_listed
  and a.archived_at is null
  and a._deleted = false;

-- Supabase's default privileges hand every new relation in `public` to `anon`.
-- On a security-definer view that grant is the only gate there is, so it is
-- revoked by name here rather than left to RLS, which the view bypasses.
revoke all on public.find_professionals from anon;
grant select on public.find_professionals to authenticated;

revoke all on public.find_asset_listings from anon;
grant select on public.find_asset_listings to authenticated;

comment on table public.asset_listings is
  'An asset its owner offers for hire or for sale. Member-only writes; the directory reads it through public.find_asset_listings.';

comment on column public.asset_listings.is_listed is
  'Published to the Find directory. Withdrawn listings are unlisted, not deleted.';

comment on view public.find_professionals is
  'The Find directory read path for practitioners: published profiles with the fields a card draws. The view is security definer because the base table is workspace-scoped, and it has no latitude or longitude column — a listed profile is consent to be found, not consent to publish where the surveyor lives.';

comment on view public.find_asset_listings is
  'The Find directory read path: a listed asset joined to its display fields. The join runs as the view owner because assets are workspace-scoped and a browser-side join would return nothing for another workspace''s listing under RLS. Cost fields (purchase_cost, purchase_date) are not columns of this view.';

comment on column public.professionals.is_listed is
  'Published to the Find directory by its owner. Cross-workspace reads go through public.find_professionals, which publishes the fields a card draws and no coordinates.';
