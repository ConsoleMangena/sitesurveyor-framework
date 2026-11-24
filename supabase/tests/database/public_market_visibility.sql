-- The anonymous market views must enforce the same publication scope as the
-- base tables, despite running with security_invoker = false.
--
-- Run with: supabase start && supabase db reset && supabase test db

begin;
create extension if not exists pgtap;

select plan(25);

insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  ('a1111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated',
   'market-public@example.com', '{"provider":"email","providers":["email"]}'::jsonb,
   '{}'::jsonb, now(), now()),
  ('a2222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated',
   'market-private@example.com', '{"provider":"email","providers":["email"]}'::jsonb,
   '{}'::jsonb, now(), now());

insert into public.workspaces (id, name, slug, type, owner_user_id)
values ('b1111111-1111-4111-8111-111111111111', 'Market Visibility Test',
        'market-visibility-test', 'business', 'a1111111-1111-4111-8111-111111111111');

insert into public.marketplace_listings
  (id, workspace_id, name, type, condition, price, currency, seller, location, is_global, status, expires_at)
values
  ('c1111111-1111-4111-8111-111111111111', 'b1111111-1111-4111-8111-111111111111',
   'Public listing', 'Instrument', 'New', 100, 'USD', 'Seller', 'Harare', true, 'available', null),
  ('c2222222-2222-4222-8222-222222222222', 'b1111111-1111-4111-8111-111111111111',
   'Private listing', 'Instrument', 'New', 100, 'USD', 'Seller', 'Harare', false, 'available', null),
  ('c3333333-3333-4333-8333-333333333333', 'b1111111-1111-4111-8111-111111111111',
   'Expired public listing', 'Instrument', 'New', 100, 'USD', 'Seller', 'Harare', true, 'available', now() - interval '1 day');

insert into public.professionals
  (id, workspace_id, name, title, discipline, experience, location, rate, rate_per,
   currency, availability, is_global)
values
  ('d1111111-1111-4111-8111-111111111111', 'b1111111-1111-4111-8111-111111111111',
   'Public Professional', 'Surveyor', 'Cadastral', '5 years', 'Harare', 50, 'hour', 'USD', 'Available', true),
  ('d2222222-2222-4222-8222-222222222222', 'b1111111-1111-4111-8111-111111111111',
   'Private Professional', 'Surveyor', 'Cadastral', '5 years', 'Harare', 50, 'hour', 'USD', 'Available', false);

insert into public.market_job_posts
  (id, workspace_id, title, discipline, location, is_global, status, closes_at)
values
  ('e1111111-1111-4111-8111-111111111111', 'b1111111-1111-4111-8111-111111111111',
   'Public job', 'Cadastral', 'Harare', true, 'open', null),
  ('e2222222-2222-4222-8222-222222222222', 'b1111111-1111-4111-8111-111111111111',
   'Private job', 'Cadastral', 'Harare', false, 'open', null),
  ('e3333333-3333-4333-8333-333333333333', 'b1111111-1111-4111-8111-111111111111',
   'Closed public job', 'Cadastral', 'Harare', true, 'closed', null);

insert into public.market_firms
  (id, workspace_id, name, location, is_global)
values
  ('f1111111-1111-4111-8111-111111111111', 'b1111111-1111-4111-8111-111111111111',
   'Public firm', 'Harare', true),
  ('f2222222-2222-4222-8222-222222222222', 'b1111111-1111-4111-8111-111111111111',
   'Private firm', 'Harare', false);

insert into public.market_reviews
  (id, kind, item_id, author_user_id, rating, body)
values
  ('01111111-1111-4111-8111-111111111111', 'professional', 'd1111111-1111-4111-8111-111111111111',
   'a1111111-1111-4111-8111-111111111111', 5, 'Public professional review'),
  ('02222222-2222-4222-8222-222222222222', 'professional', 'd2222222-2222-4222-8222-222222222222',
   'a1111111-1111-4111-8111-111111111111', 1, 'Private professional review'),
  ('03333333-3333-4333-8333-333333333333', 'firm', 'f1111111-1111-4111-8111-111111111111',
   'a1111111-1111-4111-8111-111111111111', 5, 'Public firm review'),
  ('04444444-4444-4444-8444-444444444444', 'firm', 'f2222222-2222-4222-8222-222222222222',
   'a1111111-1111-4111-8111-111111111111', 1, 'Private firm review');

insert into public.portfolio_items
  (id, professional_id, workspace_id, title)
values
  ('05111111-1111-4111-8111-111111111111', 'd1111111-1111-4111-8111-111111111111',
   'b1111111-1111-4111-8111-111111111111', 'Public portfolio item'),
  ('05222222-2222-4222-8222-222222222222', 'd2222222-2222-4222-8222-222222222222',
   'b1111111-1111-4111-8111-111111111111', 'Private portfolio item');

-- Events have no publication flag in the base schema; they are a public
-- directory. Preserve that behavior while retaining the upcoming-event filter.
insert into public.market_events
  (id, workspace_id, title, provider, starts_at, ends_at, location)
values
  ('06111111-1111-4111-8111-111111111111', 'b1111111-1111-4111-8111-111111111111',
   'Upcoming event', 'Provider', now() + interval '1 day', now() + interval '2 days', 'Online'),
  ('06222222-2222-4222-8222-222222222222', 'b1111111-1111-4111-8111-111111111111',
   'Past event', 'Provider', now() - interval '2 days', now() - interval '1 day', 'Online');

-- Execute every probe as anon, not merely as the view owner. Custom GUCs carry
-- the boolean results back after resetting the role.
do $$
begin
  execute 'set local role anon';

  perform set_config('market.test.listing_global',
    (select exists (select 1 from public.public_market_listings where id = 'c1111111-1111-4111-8111-111111111111'))::text, true);
  perform set_config('market.test.listing_private',
    (select exists (select 1 from public.public_market_listings where id = 'c2222222-2222-4222-8222-222222222222'))::text, true);
  perform set_config('market.test.listing_expired',
    (select exists (select 1 from public.public_market_listings where id = 'c3333333-3333-4333-8333-333333333333'))::text, true);

  perform set_config('market.test.professional_global',
    (select exists (select 1 from public.public_market_professionals where id = 'd1111111-1111-4111-8111-111111111111'))::text, true);
  perform set_config('market.test.professional_private',
    (select exists (select 1 from public.public_market_professionals where id = 'd2222222-2222-4222-8222-222222222222'))::text, true);

  perform set_config('market.test.job_global',
    (select exists (select 1 from public.public_market_jobs where id = 'e1111111-1111-4111-8111-111111111111'))::text, true);
  perform set_config('market.test.job_private',
    (select exists (select 1 from public.public_market_jobs where id = 'e2222222-2222-4222-8222-222222222222'))::text, true);
  perform set_config('market.test.job_closed',
    (select exists (select 1 from public.public_market_jobs where id = 'e3333333-3333-4333-8333-333333333333'))::text, true);

  perform set_config('market.test.firm_global',
    (select exists (select 1 from public.public_market_firms where id = 'f1111111-1111-4111-8111-111111111111'))::text, true);
  perform set_config('market.test.firm_private',
    (select exists (select 1 from public.public_market_firms where id = 'f2222222-2222-4222-8222-222222222222'))::text, true);

  perform set_config('market.test.review_global_professional',
    (select exists (select 1 from public.public_market_reviews where id = '01111111-1111-4111-8111-111111111111'))::text, true);
  perform set_config('market.test.review_private_professional',
    (select exists (select 1 from public.public_market_reviews where id = '02222222-2222-4222-8222-222222222222'))::text, true);
  perform set_config('market.test.review_global_firm',
    (select exists (select 1 from public.public_market_reviews where id = '03333333-3333-4333-8333-333333333333'))::text, true);
  perform set_config('market.test.review_private_firm',
    (select exists (select 1 from public.public_market_reviews where id = '04444444-4444-4444-8444-444444444444'))::text, true);

  perform set_config('market.test.portfolio_global',
    (select exists (select 1 from public.public_market_portfolio_items where id = '05111111-1111-4111-8111-111111111111'))::text, true);
  perform set_config('market.test.portfolio_private',
    (select exists (select 1 from public.public_market_portfolio_items where id = '05222222-2222-4222-8222-222222222222'))::text, true);

  perform set_config('market.test.event_upcoming',
    (select exists (select 1 from public.public_market_events where id = '06111111-1111-4111-8111-111111111111'))::text, true);
  perform set_config('market.test.event_past',
    (select exists (select 1 from public.public_market_events where id = '06222222-2222-4222-8222-222222222222'))::text, true);

  execute 'reset role';
end;
$$;

select ok(
  reloptions @> array['security_invoker=false']
  and has_table_privilege('anon', c.oid, 'select')
  and has_table_privilege('authenticated', c.oid, 'select'),
  c.oid::regclass || ' keeps owner rights and anon/authenticated SELECT grants'
)
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in (
    'public_market_listings', 'public_market_professionals', 'public_market_jobs',
    'public_market_firms', 'public_market_events', 'public_market_reviews',
    'public_market_portfolio_items'
  )
order by c.relname;

select is(current_setting('market.test.listing_global'), 'true', 'anon sees a global listing');
select is(current_setting('market.test.listing_private'), 'false', 'anon cannot see a private listing');
select is(current_setting('market.test.listing_expired'), 'false', 'anon cannot see an expired global listing');
select is(current_setting('market.test.professional_global'), 'true', 'anon sees a global professional');
select is(current_setting('market.test.professional_private'), 'false', 'anon cannot see a private professional');
select is(current_setting('market.test.job_global'), 'true', 'anon sees a global open job');
select is(current_setting('market.test.job_private'), 'false', 'anon cannot see a private job');
select is(current_setting('market.test.job_closed'), 'false', 'anon cannot see a closed global job');
select is(current_setting('market.test.firm_global'), 'true', 'anon sees a global firm');
select is(current_setting('market.test.firm_private'), 'false', 'anon cannot see a private firm');
select is(current_setting('market.test.review_global_professional'), 'true', 'anon sees a review for a global professional');
select is(current_setting('market.test.review_private_professional'), 'false', 'anon cannot see a review for a private professional');
select is(current_setting('market.test.review_global_firm'), 'true', 'anon sees a review for a global firm');
select is(current_setting('market.test.review_private_firm'), 'false', 'anon cannot see a review for a private firm');
select is(current_setting('market.test.portfolio_global'), 'true', 'anon sees a global professional portfolio item');
select is(current_setting('market.test.portfolio_private'), 'false', 'anon cannot see a private professional portfolio item');
select is(current_setting('market.test.event_upcoming'), 'true', 'anon sees an upcoming public-directory event');
select is(current_setting('market.test.event_past'), 'false', 'anon cannot see a past event');

select * from finish();
rollback;
