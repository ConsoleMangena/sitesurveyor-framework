-- Public reactions (likes and emoji reactions) on market items.
--
-- The market is public, so anyone may react — signed-in users are keyed by
-- auth.users, anonymous visitors by a device key stored in the browser.
-- One reaction per person per item; toggling is delete + insert from the
-- client, so only insert/delete grants are needed.

create table if not exists public.market_reactions (
  id uuid primary key default gen_random_uuid(),
  target_kind text not null,
  target_id uuid not null,
  user_id uuid references auth.users(id) on delete cascade,
  anon_key text,
  reaction text not null default 'like',
  created_at timestamptz not null default now()
);

-- One row per signed-in user per item, and one per device key per item.
create unique index if not exists market_reactions_user_uidx
  on public.market_reactions (target_kind, target_id, user_id)
  where user_id is not null;
create unique index if not exists market_reactions_anon_uidx
  on public.market_reactions (target_kind, target_id, anon_key)
  where anon_key is not null;

alter table public.market_reactions enable row level security;

-- Counts are public, like the rest of the market.
create policy "Anyone can read market reactions"
  on public.market_reactions for select
  to anon, authenticated
  using (true);

-- Signed-in users manage only their own rows.
create policy "Users manage their market reactions"
  on public.market_reactions for all
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- Anonymous visitors react through a browser device key.
create policy "Visitors insert device-key reactions"
  on public.market_reactions for insert
  to anon, authenticated
  with check (user_id is null and anon_key is not null);

create policy "Visitors delete device-key reactions"
  on public.market_reactions for delete
  to anon, authenticated
  using (user_id is null and anon_key is not null);

grant select on public.market_reactions to anon, authenticated;
grant insert, delete on public.market_reactions to anon, authenticated;

-- Per-item reaction tallies, readable by everyone (same pattern as
-- public_market_listings: the view runs as its owner so the public can
-- read aggregate counts without seeing individual rows).
create or replace view public.market_reaction_counts as
select target_kind, target_id, reaction, count(*)::bigint as count
from public.market_reactions
group by target_kind, target_id, reaction;

alter view public.market_reaction_counts set (security_invoker = false);
grant select on public.market_reaction_counts to anon, authenticated;
