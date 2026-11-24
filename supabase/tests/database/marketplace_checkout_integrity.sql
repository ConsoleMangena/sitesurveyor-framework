-- Checkout denomination integrity. Run with: supabase db reset && supabase test db
begin;
create extension if not exists pgtap;
select plan(5);

insert into auth.users (id, email, instance_id, aud, role, raw_app_meta_data, raw_user_meta_data,
                        created_at, updated_at)
values
  ('a1111111-1111-4111-8111-111111111111', 'buyer@test.local', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', '{}', '{}', now(), now()),
  ('a2222222-2222-4222-8222-222222222222', 'seller@test.local', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', '{}', '{}', now(), now());
insert into public.workspaces (id, name, slug, type, owner_user_id, marketplace_wallet_address)
values
  ('b1111111-1111-4111-8111-111111111111', 'Seller', 'checkout-seller-test', 'business',
   'a2222222-2222-4222-8222-222222222222', 'So11111111111111111111111111111111111111112'),
  ('b2222222-2222-4222-8222-222222222222', 'Buyer', 'checkout-buyer-test', 'business',
   'a1111111-1111-4111-8111-111111111111', null);
insert into public.workspace_members (workspace_id, user_id, role, status)
values
  ('b1111111-1111-4111-8111-111111111111', 'a2222222-2222-4222-8222-222222222222', 'owner', 'active'),
  ('b2222222-2222-4222-8222-222222222222', 'a1111111-1111-4111-8111-111111111111', 'owner', 'active');
insert into public.marketplace_listings
  (id, workspace_id, name, type, condition, price, currency, seller, location, is_global, status, expires_at)
values
  ('c1111111-1111-4111-8111-111111111111', 'b1111111-1111-4111-8111-111111111111',
   'USDC listing', 'Instrument', 'New', 250, 'USDC', 'Seller', 'Harare', true, 'available', null),
  ('c2222222-2222-4222-8222-222222222222', 'b1111111-1111-4111-8111-111111111111',
   'Unsupported listing', 'Instrument', 'New', 250, 'USD', 'Seller', 'Harare', true, 'available', null);

select set_config('request.jwt.claim.sub', 'a1111111-1111-4111-8111-111111111111', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select is(
  (select currency from public.market_create_order(
    'c1111111-1111-4111-8111-111111111111',
    'b2222222-2222-4222-8222-222222222222',
    ' usdc ',
    'So11111111111111111111111111111111111111112')),
  'USDC',
  'checkout derives the normalized denomination from the listing'
);
select is(
  (select amount from public.market_create_order(
    'c1111111-1111-4111-8111-111111111111',
    'b2222222-2222-4222-8222-222222222222',
    'USDC',
    'So11111111111111111111111111111111111111112')),
  250::numeric,
  'checkout uses the listing amount'
);
select throws_ok(
  $$select public.market_create_order(
    'c1111111-1111-4111-8111-111111111111',
    'b2222222-2222-4222-8222-222222222222',
    'SOL',
    'So11111111111111111111111111111111111111112')$$,
  'P0001', 'The payment currency must match the listing currency.',
  'checkout rejects a client-supplied denomination mismatch'
);
select ok(not exists (
  select 1 from public.marketplace_orders
  where listing_id = 'c1111111-1111-4111-8111-111111111111' and currency = 'SOL'
), 'a rejected mismatch creates no mismatched order');
select throws_ok(
  $$select public.market_create_order(
    'c2222222-2222-4222-8222-222222222222',
    'b2222222-2222-4222-8222-222222222222',
    'USDC',
    'So11111111111111111111111111111111111111112')$$,
  'P0001', 'This listing is not priced in a supported Solana token.',
  'checkout rejects unsupported listing currencies'
);

select * from finish();
rollback;
