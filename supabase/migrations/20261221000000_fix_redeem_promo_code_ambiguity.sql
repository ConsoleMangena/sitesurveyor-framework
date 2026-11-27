-- Fix "column reference \"code\" is ambiguous" in redeem_promo_code.
-- The function's OUT parameters (code, credits, workspace_id) collide with
-- bare column references in the body; qualify them with the table alias.
-- Return column names are unchanged (the web client reads row.code/credits).

create or replace function public.redeem_promo_code(p_code text)
returns table(code text, credits bigint, workspace_id uuid)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code public.promo_codes%rowtype;
  v_profile public.profiles%rowtype;
  v_workspace uuid;
  v_user_redemptions integer;
  v_total_redemptions bigint;
begin
  if auth.uid() is null then
    raise exception 'Sign in to redeem a promo code';
  end if;
  if p_code is null or btrim(p_code) = '' then
    raise exception 'Enter a promo code';
  end if;

  select pc.* into v_code
  from public.promo_codes pc
  where upper(pc.code) = upper(btrim(p_code));
  if not found then
    raise exception 'That promo code does not exist';
  end if;
  if not v_code.active then
    raise exception 'That promo code is no longer active';
  end if;
  if v_code.starts_at is not null and v_code.starts_at > now() then
    raise exception 'That promo code is not active yet';
  end if;
  if v_code.expires_at is not null and v_code.expires_at <= now() then
    raise exception 'That promo code has expired';
  end if;
  if v_code.max_redemptions is not null then
    select count(*) into v_total_redemptions
    from public.promo_code_redemptions r
    where r.promo_code_id = v_code.id;
    if v_total_redemptions >= v_code.max_redemptions then
      raise exception 'That promo code has been fully redeemed';
    end if;
  end if;

  select count(*) into v_user_redemptions
  from public.promo_code_redemptions r
  where r.promo_code_id = v_code.id and r.user_id = auth.uid();
  if v_user_redemptions >= v_code.per_user_limit then
    raise exception 'You have already redeemed that promo code';
  end if;

  select p.* into v_profile from public.profiles p where p.id = auth.uid();
  if not found then
    raise exception 'Profile not found';
  end if;

  -- Credit the user's default workspace, else their first active membership.
  v_workspace := v_profile.default_workspace_id;
  if v_workspace is null then
    select m.workspace_id into v_workspace
    from public.workspace_members m
    where m.user_id = auth.uid() and m.status = 'active'
    order by m.joined_at nulls last
    limit 1;
  end if;
  if v_workspace is null then
    raise exception 'You have no workspace to credit';
  end if;

  perform public.award_credit_bonus(
    v_workspace,
    auth.uid(),
    'promo:' || v_code.code || ':' || auth.uid()::text,
    v_code.credits::integer,
    'Promo code ' || v_code.code
  );

  insert into public.promo_code_redemptions (promo_code_id, user_id, workspace_id, credits)
  values (v_code.id, auth.uid(), v_workspace, v_code.credits);

  insert into audit.activity_log (workspace_id, actor_user_id, entity_table, entity_id, action, details)
  values (v_workspace, auth.uid(), 'promo_codes', v_code.id, 'redeem_promo_code',
          jsonb_build_object('code', v_code.code, 'credits', v_code.credits));

  return query select v_code.code, v_code.credits, v_workspace;
end;
$$;

grant execute on function public.redeem_promo_code(text) to authenticated;

-- award_credit_bonus() logs kind 'bonus', but the base schema's check
-- constraint predates it (the old project had it added out-of-band).
alter table public.workspace_ai_credit_transactions
  drop constraint if exists workspace_ai_credit_transactions_kind_check,
  add constraint workspace_ai_credit_transactions_kind_check
  check (kind in ('purchase', 'usage', 'refund', 'reversal', 'adjustment', 'bonus'));
