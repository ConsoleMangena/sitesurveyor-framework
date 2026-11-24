-- Marketplace checkout authorization and server-derived payment intent.
-- Buyers may create orders only through the RPC below; direct table inserts
-- remain denied by RLS, and payout/signature/cancel operations require an
-- active membership in the workspace they affect.

drop function if exists public.market_listing_payout(uuid);

create or replace function public.market_listing_payout(p_listing_id uuid)
returns table (wallet_address text)
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    nullif(w.marketplace_wallet_address, ''),
    nullif(l.seller_wallet_address, '')
  ) as wallet_address
  from public.marketplace_listings l
  left join public.workspaces w on w.id = l.workspace_id
  where l.id = p_listing_id
    and l.status = 'available'
    and (l.expires_at is null or l.expires_at > now())
    and (l.is_global or public.is_workspace_member(l.workspace_id))
    and coalesce(nullif(w.marketplace_wallet_address, ''),
                 nullif(l.seller_wallet_address, '')) is not null;
$$;

comment on function public.market_listing_payout(uuid) is
  'Current seller wallet for an available listing visible to the authenticated caller.';
revoke all on function public.market_listing_payout(uuid) from public, anon;
grant execute on function public.market_listing_payout(uuid) to authenticated;

create or replace function public.market_create_order(
  p_listing_id uuid,
  p_buyer_workspace_id uuid,
  p_currency text,
  p_payer_wallet_address text
)
returns setof public.marketplace_orders
language plpgsql
security definer
set search_path = public
as $$
declare
  v_listing public.marketplace_listings%rowtype;
  v_currency text := upper(trim(p_currency));
  v_payer text := trim(p_payer_wallet_address);
  v_wallet text;
begin
  if auth.uid() is null then
    raise exception 'Sign in to create a marketplace order.';
  end if;
  if not exists (
    select 1 from public.workspace_members
    where workspace_id = p_buyer_workspace_id
      and user_id = auth.uid()
      and status = 'active'
  ) then
    raise exception 'You must be an active member of the buyer workspace.';
  end if;
  if v_currency not in ('SOL', 'USDC') then
    raise exception 'Only SOL and USDC payments are supported.';
  end if;
  if v_payer !~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$' then
    raise exception 'A valid Solana payer wallet is required.';
  end if;

  select * into v_listing
  from public.marketplace_listings
  where id = p_listing_id
    and status = 'available'
    and (expires_at is null or expires_at > now())
    and (is_global or public.is_workspace_member(workspace_id))
    and price > 0;

  if not found then
    raise exception 'This listing is not available for checkout.';
  end if;
  if upper(trim(coalesce(v_listing.currency, ''))) not in ('SOL', 'USDC') then
    raise exception 'This listing is not priced in a supported Solana token.';
  end if;
  if v_currency <> upper(trim(v_listing.currency)) then
    raise exception 'The payment currency must match the listing currency.';
  end if;

  select coalesce(nullif(marketplace_wallet_address, ''),
                  nullif(v_listing.seller_wallet_address, ''))
    into v_wallet
  from public.workspaces
  where id = v_listing.workspace_id;

  if v_wallet is null then
    raise exception 'The seller has not configured a Solana payout wallet.';
  end if;

  return query
  insert into public.marketplace_orders (
    buyer_workspace_id, listing_workspace_id, listing_id, amount, currency,
    platform_fee_amount, provider, external_payment_ref, payment_status, metadata
  ) values (
    p_buyer_workspace_id, v_listing.workspace_id, v_listing.id, v_listing.price,
    v_currency, 0, 'solana', null, 'pending',
    jsonb_build_object(
      'listing_type', v_listing.listing_type,
      'listing_currency', v_listing.currency,
      'listing_price', v_listing.price,
      'token', v_currency,
      'seller_wallet_address', v_wallet,
      'payer_wallet_address', v_payer
    )
  )
  returning *;
end;
$$;

comment on function public.market_create_order(uuid, uuid, text, text) is
  'Creates a pending Solana order with seller, amount, wallet and payer derived server-side.';
revoke all on function public.market_create_order(uuid, uuid, text, text) from public, anon;
grant execute on function public.market_create_order(uuid, uuid, text, text) to authenticated;

create or replace function public.market_order_attach_signature(
  p_order_id uuid,
  p_signature text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text;
begin
  if auth.uid() is null or coalesce(trim(p_signature), '') = '' then
    raise exception 'Sign in and provide a transaction signature.';
  end if;

  update public.marketplace_orders
     set external_payment_ref = trim(p_signature),
         payment_status = 'submitted',
         updated_at = now()
   where id = p_order_id
     and payment_status = 'pending'
     and external_payment_ref is null
     and exists (
       select 1 from public.workspace_members
       where workspace_id = marketplace_orders.buyer_workspace_id
         and user_id = auth.uid()
         and status = 'active'
     )
  returning payment_status into v_status;

  if v_status is null then
    raise exception 'That payment is not open for a signature (it may already be confirmed).';
  end if;
  return v_status;
end;
$$;

revoke all on function public.market_order_attach_signature(uuid, text) from public;
grant execute on function public.market_order_attach_signature(uuid, text) to authenticated;

create or replace function public.market_order_cancel(p_order_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text;
begin
  if auth.uid() is null then
    raise exception 'Sign in to cancel a marketplace order.';
  end if;

  update public.marketplace_orders
     set payment_status = 'cancelled',
         updated_at = now()
   where id = p_order_id
     and payment_status = 'pending'
     and external_payment_ref is null
     and exists (
       select 1 from public.workspace_members
       where workspace_id = marketplace_orders.buyer_workspace_id
         and user_id = auth.uid()
         and status = 'active'
     )
  returning payment_status into v_status;

  return coalesce(v_status, 'unchanged');
end;
$$;

revoke all on function public.market_order_cancel(uuid) from public;
grant execute on function public.market_order_cancel(uuid) to authenticated;

-- One on-chain transaction cannot settle two orders.
create unique index if not exists marketplace_orders_external_payment_ref_unique
  on public.marketplace_orders (external_payment_ref)
  where external_payment_ref is not null;
