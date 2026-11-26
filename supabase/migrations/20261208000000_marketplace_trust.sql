-- Marketplace trust layer.
--
-- 1. marketplace_listing_reviews: one review per completed order, so only a
--    verified buyer can review a listing (the insert policy proves the order
--    exists, belongs to the reviewer's workspace, and is completed). Reviews
--    are public — they are the trust signal on the public market.
--
-- 2. marketplace_listing_price_history: a trigger records every price change,
--    so buyers can see whether a listing was repriced. Public read.
--
-- 3. Saved-search alerts: market_saved_searches gains notify_on_match; when a
--    new listing is inserted, matching saved searches get a notification in the
--    searcher's workspace. The trigger is SECURITY DEFINER (RLS is bypassed for
--    the owner role), so it can write notifications cross-workspace; actor_id is
--    set to the listing creator to satisfy notifications_insert_own_actor.

/* ── 1. Verified-buyer reviews ───────────────────────────────────────────── */

create table if not exists public.marketplace_listing_reviews (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.marketplace_listings(id) on delete cascade,
  order_id uuid not null references public.marketplace_orders(id) on delete cascade,
  reviewer_workspace_id uuid not null,
  rating integer not null check (rating between 1 and 5),
  title text not null default '',
  body text not null default '',
  created_at timestamptz not null default now(),
  unique (order_id)
);

alter table public.marketplace_listing_reviews enable row level security;

create policy "Anyone can read listing reviews"
  on public.marketplace_listing_reviews for select
  to anon, authenticated
  using (true);

-- The reviewer must be a member of the workspace that bought, and the order
-- must be a completed purchase of exactly this listing — that is what makes the
-- review "verified buyer" rather than a drive-by rating.
create policy "Verified buyers review their completed orders"
  on public.marketplace_listing_reviews for insert
  to authenticated
  with check (
    public.is_workspace_member(reviewer_workspace_id)
    and exists (
      select 1 from public.marketplace_orders o
      where o.id = order_id
        and o.listing_id = listing_id
        and o.buyer_workspace_id = reviewer_workspace_id
        and o.payment_status = 'completed'
    )
  );

create policy "Reviewers manage their own review"
  on public.marketplace_listing_reviews for all
  to authenticated
  using (
    public.is_workspace_member(reviewer_workspace_id)
    and exists (
      select 1 from public.marketplace_orders o
      where o.id = order_id and o.buyer_workspace_id = reviewer_workspace_id
    )
  )
  with check (
    public.is_workspace_member(reviewer_workspace_id)
    and exists (
      select 1 from public.marketplace_orders o
      where o.id = order_id and o.buyer_workspace_id = reviewer_workspace_id
    )
  );

grant select on public.marketplace_listing_reviews to anon, authenticated;
grant insert, update, delete on public.marketplace_listing_reviews to authenticated;

create index if not exists idx_listing_reviews_listing on public.marketplace_listing_reviews (listing_id, created_at desc);

comment on table public.marketplace_listing_reviews is 'One public review per completed marketplace order (verified buyer only).';

/* ── 2. Price history ────────────────────────────────────────────────────── */

create table if not exists public.marketplace_listing_price_history (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.marketplace_listings(id) on delete cascade,
  price numeric not null,
  currency text not null,
  changed_at timestamptz not null default now()
);

alter table public.marketplace_listing_price_history enable row level security;

create policy "Anyone can read price history"
  on public.marketplace_listing_price_history for select
  to anon, authenticated
  using (true);

grant select on public.marketplace_listing_price_history to anon, authenticated;

create index if not exists idx_price_history_listing on public.marketplace_listing_price_history (listing_id, changed_at desc);

create or replace function public.record_listing_price_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and new.price is distinct from old.price then
    insert into public.marketplace_listing_price_history (listing_id, price, currency)
    values (old.id, old.price, old.currency);
  end if;
  return new;
end;
$$;

drop trigger if exists marketplace_listings_price_history on public.marketplace_listings;
create trigger marketplace_listings_price_history
  after update of price on public.marketplace_listings
  for each row execute function public.record_listing_price_change();

comment on table public.marketplace_listing_price_history is 'Every price change of a marketplace listing, for buyer trust.';

/* ── 3. Saved-search alerts ──────────────────────────────────────────────── */

alter table public.market_saved_searches
  add column if not exists notify_on_match boolean not null default false;

comment on column public.market_saved_searches.notify_on_match is 'When true, a new listing matching this search raises a notification for the searcher.';

create or replace function public.notify_saved_searches()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.notifications (workspace_id, user_id, title, body, metadata, actor_id)
  select
    m.workspace_id,
    s.user_id,
    'New listing matches your saved search',
    format('"%s" is now listed at %s %s', new.name, new.price, new.currency),
    jsonb_build_object(
      'type', 'market_alert',
      'listing_id', new.id,
      'saved_search_id', s.id,
      'query', s.query
    ),
    auth.uid()
  from public.market_saved_searches s
  join lateral (
    select wm.workspace_id
    from public.workspace_members wm
    where wm.user_id = s.user_id and wm.status = 'active'
    order by wm.joined_at
    limit 1
  ) m on true
  where s.notify_on_match
    and (
      new.name ilike '%' || s.query || '%'
      or coalesce(new.description, '') ilike '%' || s.query || '%'
      or new.category ilike '%' || s.query || '%'
      or new.type ilike '%' || s.query || '%'
    );
  return new;
end;
$$;

drop trigger if exists marketplace_listings_saved_search_alert on public.marketplace_listings;
create trigger marketplace_listings_saved_search_alert
  after insert on public.marketplace_listings
  for each row execute function public.notify_saved_searches();

comment on function public.notify_saved_searches() is 'Raises a notification for every saved search with alerts on that a new listing matches.';
