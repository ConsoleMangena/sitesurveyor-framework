-- Promo codes: admin-created codes that users redeem for workspace AI credits.
--
--   * promo_codes        — the codes (credits, limits, validity window, active flag)
--   * promo_code_redemptions — one row per user per code (idempotent per user)
--   * redeem_promo_code  — user RPC: validates the code and credits the user's
--                          workspace via the existing award_credit_bonus ledger RPC
--   * admin_* RPCs       — create / toggle / list codes and redemptions
-- Every write is audit-logged.

create table if not exists public.promo_codes (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  label text,
  credits bigint not null check (credits > 0),
  max_redemptions integer check (max_redemptions is null or max_redemptions > 0),
  per_user_limit integer not null default 1 check (per_user_limit > 0),
  active boolean not null default true,
  starts_at timestamptz,
  expires_at timestamptz,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.promo_code_redemptions (
  id uuid primary key default gen_random_uuid(),
  promo_code_id uuid not null references public.promo_codes (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  credits bigint not null check (credits > 0),
  created_at timestamptz not null default now(),
  unique (promo_code_id, user_id)
);

alter table public.promo_codes enable row level security;
alter table public.promo_code_redemptions enable row level security;

-- Admins manage codes; anyone signed in can see active, in-window codes (so the
-- redeem UI can show what a code is worth before submitting).
drop policy if exists "promo_codes_admin_all" on public.promo_codes;
create policy "promo_codes_admin_all" on public.promo_codes
  for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

drop policy if exists "promo_codes_public_read_active" on public.promo_codes;
create policy "promo_codes_public_read_active" on public.promo_codes
  for select to authenticated
  using (active and (starts_at is null or starts_at <= now()) and (expires_at is null or expires_at > now()));

drop policy if exists "promo_redemptions_admin_all" on public.promo_code_redemptions;
create policy "promo_redemptions_admin_all" on public.promo_code_redemptions
  for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

drop policy if exists "promo_redemptions_self_read" on public.promo_code_redemptions;
create policy "promo_redemptions_self_read" on public.promo_code_redemptions
  for select to authenticated using (user_id = auth.uid());

grant select on public.promo_codes to authenticated;
grant insert, update, delete on public.promo_codes to authenticated;
grant select on public.promo_code_redemptions to authenticated;

-- ── User redeem ────────────────────────────────────────────────────────────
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

  select * into v_code
  from public.promo_codes
  where upper(code) = upper(btrim(p_code));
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
    from public.promo_code_redemptions
    where promo_code_id = v_code.id;
    if v_total_redemptions >= v_code.max_redemptions then
      raise exception 'That promo code has been fully redeemed';
    end if;
  end if;

  select count(*) into v_user_redemptions
  from public.promo_code_redemptions
  where promo_code_id = v_code.id and user_id = auth.uid();
  if v_user_redemptions >= v_code.per_user_limit then
    raise exception 'You have already redeemed that promo code';
  end if;

  select * into v_profile from public.profiles where id = auth.uid();
  if not found then
    raise exception 'Profile not found';
  end if;

  -- Credit the user's default workspace, else their first active membership.
  v_workspace := v_profile.default_workspace_id;
  if v_workspace is null then
    select workspace_id into v_workspace
    from public.workspace_members
    where user_id = auth.uid() and status = 'active'
    order by joined_at nulls last
    limit 1;
  end if;
  if v_workspace is null then
    raise exception 'You have no workspace to credit';
  end if;

  perform public.award_credit_bonus(
    v_workspace,
    auth.uid(),
    'promo:' || v_code.code || ':' || auth.uid()::text,
    v_code.credits,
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

-- ── Admin management ───────────────────────────────────────────────────────
create or replace function public.admin_create_promo_code(
  p_code text,
  p_credits bigint,
  p_label text default null,
  p_max_redemptions integer default null,
  p_per_user_limit integer default 1,
  p_expires_at timestamptz default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_code text := upper(btrim(coalesce(p_code, '')));
begin
  if not public.is_platform_admin() then
    raise exception 'Platform administrator access required';
  end if;
  if length(v_code) < 4 or length(v_code) > 40 then
    raise exception 'Promo codes are 4–40 characters';
  end if;
  if v_code !~ '^[A-Z0-9-]+$' then
    raise exception 'Promo codes may only contain letters, numbers and dashes';
  end if;
  if p_credits is null or p_credits <= 0 then
    raise exception 'Credits must be positive';
  end if;
  if p_per_user_limit is null or p_per_user_limit <= 0 then
    raise exception 'Per-user limit must be positive';
  end if;
  if p_max_redemptions is not null and p_max_redemptions <= 0 then
    raise exception 'Max redemptions must be positive';
  end if;

  insert into public.promo_codes (code, label, credits, max_redemptions, per_user_limit, expires_at, created_by)
  values (v_code, p_label, p_credits, p_max_redemptions, p_per_user_limit, p_expires_at, auth.uid())
  on conflict (code) do update
    set label = excluded.label,
        credits = excluded.credits,
        max_redemptions = excluded.max_redemptions,
        per_user_limit = excluded.per_user_limit,
        expires_at = excluded.expires_at,
        active = true,
        updated_at = now()
  returning id into v_id;

  insert into audit.activity_log (actor_user_id, entity_table, entity_id, action, details)
  values (auth.uid(), 'promo_codes', v_id, 'admin_create_promo_code',
          jsonb_build_object('code', v_code, 'credits', p_credits, 'max_redemptions', p_max_redemptions));

  return v_id;
end;
$$;

create or replace function public.admin_set_promo_code_active(p_promo_code_id uuid, p_active boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Platform administrator access required';
  end if;
  update public.promo_codes
  set active = p_active, updated_at = now()
  where id = p_promo_code_id;
  if not found then
    raise exception 'Promo code not found';
  end if;

  insert into audit.activity_log (actor_user_id, entity_table, entity_id, action, details)
  values (auth.uid(), 'promo_codes', p_promo_code_id, 'admin_set_promo_code_active',
          jsonb_build_object('active', p_active));
end;
$$;

create or replace function public.admin_list_promo_codes()
returns table(
  id uuid, code text, label text, credits bigint, max_redemptions integer,
  per_user_limit integer, active boolean, starts_at timestamptz, expires_at timestamptz,
  created_at timestamptz, redemption_count bigint
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Platform administrator access required';
  end if;
  return query
  select c.id, c.code, c.label, c.credits, c.max_redemptions, c.per_user_limit,
         c.active, c.starts_at, c.expires_at, c.created_at,
         (select count(*) from public.promo_code_redemptions r where r.promo_code_id = c.id)
  from public.promo_codes c
  order by c.created_at desc;
end;
$$;

create or replace function public.admin_list_promo_redemptions(p_promo_code_id uuid)
returns table(id uuid, user_id uuid, workspace_id uuid, credits bigint, created_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Platform administrator access required';
  end if;
  return query
  select r.id, r.user_id, r.workspace_id, r.credits, r.created_at
  from public.promo_code_redemptions r
  where r.promo_code_id = p_promo_code_id
  order by r.created_at desc;
end;
$$;

grant execute on function public.redeem_promo_code(text) to authenticated;
grant execute on function public.admin_create_promo_code(text, bigint, text, integer, integer, timestamptz) to authenticated;
grant execute on function public.admin_set_promo_code_active(uuid, boolean) to authenticated;
grant execute on function public.admin_list_promo_codes() to authenticated;
grant execute on function public.admin_list_promo_redemptions(uuid) to authenticated;
