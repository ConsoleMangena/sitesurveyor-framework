-- Referral / invite rewards in SiteSurveyor credits.
--
-- Every profile gets a referral code (SS-XXXXXXXX). A signup that arrives
-- with ?ref=<code> in its auth metadata is recorded in public.referrals when
-- its profile row lands, and both sides — the referrer's workspace and the
-- new user's workspace, when it already exists — are credited a bonus in the
-- AI-credit ledger. The award is idempotent on the referred user and runs in
-- its own exception block so a referral problem can never break a signup.

alter table public.profiles
  add column if not exists referral_code text unique;

create or replace function public.generate_referral_code()
returns text
language plpgsql
as $$
declare
  v_code text;
begin
  loop
    v_code := 'SS-' || upper(substring(md5(gen_random_uuid()::text || clock_timestamp()::text) from 1 for 8));
    exit when not exists (select 1 from public.profiles where referral_code = v_code);
  end loop;
  return v_code;
end;
$$;

-- Backfill codes for existing profiles, then keep them filled forever.
update public.profiles
set referral_code = public.generate_referral_code()
where referral_code is null;

create or replace function public.ensure_referral_code()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.referral_code is null or btrim(new.referral_code) = '' then
    new.referral_code := public.generate_referral_code();
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_referral_code on public.profiles;
create trigger profiles_referral_code
  before insert or update on public.profiles
  for each row execute function public.ensure_referral_code();

comment on column public.profiles.referral_code is 'Shareable referral code (SS-XXXXXXXX), shown on the workspace Invite & earn card.';

/* ── Referrals ───────────────────────────────────────────────────────────── */

create table if not exists public.referrals (
  id uuid primary key default gen_random_uuid(),
  referrer_user_id uuid not null references public.profiles(id) on delete cascade,
  referred_user_id uuid not null unique references public.profiles(id) on delete cascade,
  bonus_credits integer not null default 50 check (bonus_credits > 0),
  status text not null default 'credited' check (status in ('pending', 'credited')),
  created_at timestamptz not null default now(),
  credited_at timestamptz
);

alter table public.referrals enable row level security;

create policy "Users see their own referrals"
  on public.referrals for select
  to authenticated
  using (referrer_user_id = auth.uid() or referred_user_id = auth.uid());

grant select on public.referrals to authenticated;

comment on table public.referrals is 'One row per referred signup; the bonus is paid once, in workspace AI credits.';

/* ── Award on signup ─────────────────────────────────────────────────────── */

create or replace function public.award_credit_bonus(
  p_workspace_id uuid,
  p_user_id uuid,
  p_operation_id text,
  p_credits integer,
  p_description text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_balance bigint;
begin
  insert into public.workspace_ai_credit_accounts (workspace_id)
  values (p_workspace_id)
  on conflict (workspace_id) do nothing;

  select balance into v_balance
  from public.workspace_ai_credit_accounts
  where workspace_id = p_workspace_id
  for update;

  update public.workspace_ai_credit_accounts
  set balance = balance + p_credits, updated_at = now()
  where workspace_id = p_workspace_id
  returning balance into v_balance;

  insert into public.workspace_ai_credit_transactions (
    workspace_id, actor_user_id, kind, credits_delta, balance_after, operation_id, description
  ) values (
    p_workspace_id, p_user_id, 'bonus', p_credits, v_balance, p_operation_id, p_description
  );
end;
$$;

create or replace function public.record_referral()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code text;
  v_referrer_id uuid;
  v_referrer_workspace uuid;
  v_bonus integer := 50;
begin
  -- The referral code travels in the auth metadata of the signup request.
  select raw_user_meta_data ->> 'referral_code' into v_code
  from auth.users
  where id = new.id;

  if v_code is null or btrim(v_code) = '' then
    return new;
  end if;

  select id, default_workspace_id into v_referrer_id, v_referrer_workspace
  from public.profiles
  where referral_code = upper(btrim(v_code));

  if v_referrer_id is null or v_referrer_id = new.id then
    return new; -- unknown or self-referral: ignore
  end if;

  -- The whole award must never break the signup that triggered it.
  begin
    insert into public.referrals (referrer_user_id, referred_user_id, bonus_credits, status, credited_at)
    values (v_referrer_id, new.id, v_bonus, 'credited', now())
    on conflict (referred_user_id) do nothing;

    if found or exists (select 1 from public.referrals where referred_user_id = new.id and credited_at is not null) then
      -- Referrer's workspace always gets the bonus.
      if v_referrer_workspace is not null then
        perform public.award_credit_bonus(
          v_referrer_workspace, v_referrer_id,
          'referral:' || new.id::text, v_bonus,
          'Referral bonus — a new SiteSurveyor signed up with your code'
        );
      end if;
      -- The new user's own workspace gets the welcome bonus when it exists yet
      -- (provider signups allocate theirs in the onboarding survey instead).
      if new.default_workspace_id is not null then
        perform public.award_credit_bonus(
          new.default_workspace_id, new.id,
          'referral-welcome:' || new.id::text, v_bonus,
          'Welcome bonus — you signed up with a referral code'
        );
      end if;
    end if;
  exception when others then
    raise warning 'Referral for new user % could not be recorded: %', new.id, sqlerrm;
  end;

  return new;
end;
$$;

drop trigger if exists profiles_record_referral on public.profiles;
create trigger profiles_record_referral
  after insert on public.profiles
  for each row execute function public.record_referral();

comment on function public.record_referral() is 'Credits the referral bonus when a signup arrives with a valid ?ref= code.';
