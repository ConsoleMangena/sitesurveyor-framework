-- SiteSurveyor AI: sources, per-reply cost and a workspace budget.
--
-- Three things were missing from the assistant's accounting:
--
-- 1. `ai_messages.metadata` — nothing on a stored reply said where the answer
--    came from, so a reloaded chat lost the sources and the price of the turn.
--    The column carries both: {"citations": [...], "credits": 3}.
-- 2. `ai_chat_credits()` — the UI could not tell a person what one reply costs
--    before they sent it, because the rate lives in billing_operation_rates,
--    which members cannot read.
-- 3. A monthly budget. Credits fail closed when the balance runs out, but a
--    shared workspace has no way to say "the assistant may spend 5,000 credits
--    a month". `workspace_settings.settings.ai_monthly_credit_budget` is now
--    enforced by the same function that spends, so the limit cannot be bypassed
--    by a caller that skips a UI check.

alter table public.ai_messages
  add column if not exists metadata jsonb not null default '{}'::jsonb;

comment on column public.ai_messages.metadata is
  'Machine-readable extras for a stored message: citations (the rows an answer was built from) and credits (what the turn cost).';

/** Credits one AI chat reply costs, for the model picker and the receipt. */
create or replace function public.ai_chat_credits()
returns bigint
language sql
stable
security definer
set search_path = public
as $$
  select credits
    from public.billing_operation_rates
   where operation = 'ai.chat' and active
   limit 1
$$;

revoke all on function public.ai_chat_credits() from public, anon;
grant execute on function public.ai_chat_credits() to authenticated, service_role;

/**
 * Record how the reader rated a reply (1 good, -1 bad, 0 clears it).
 *
 * Ratings are what turn a complaint into a test case, so they are stored on the
 * message rather than kept in the browser. The update is a definer function
 * because ai_messages has no UPDATE policy on purpose: a chat history is
 * append-only for the author, except for this one field.
 */
create or replace function public.rate_ai_message(p_message_id uuid, p_rating smallint)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_rating not in (-1, 0, 1) then
    raise exception 'A rating is -1, 0 or 1';
  end if;

  update public.ai_messages
     set metadata = case
           when p_rating = 0 then metadata - 'rating'
           else jsonb_set(metadata, '{rating}', to_jsonb(p_rating), true)
         end
   where id = p_message_id
     and user_id = auth.uid()
     and role = 'assistant';

  if not found then
    raise exception 'That message is not yours to rate';
  end if;
end;
$$;

revoke all on function public.rate_ai_message(uuid, smallint) from public, anon;
grant execute on function public.rate_ai_message(uuid, smallint) to authenticated;

/**
 * The spend function, with an optional monthly ceiling.
 *
 * Everything above the budget block is the existing behaviour (idempotent on
 * the operation id, active-member check, insufficient balance). The added guard
 * reads the workspace's own setting, so a workspace without one behaves exactly
 * as before.
 */
create or replace function public.spend_workspace_ai_credits_with_amount(
  p_workspace_id uuid,
  p_user_id uuid,
  p_operation_id text,
  p_operation text,
  p_description text,
  p_credits bigint
)
returns table(transaction_id uuid, remaining_balance bigint, credits_charged bigint)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rate public.billing_operation_rates%rowtype;
  v_balance bigint;
  v_existing public.workspace_ai_credit_transactions%rowtype;
  v_transaction_id uuid;
  v_amount bigint;
  v_budget bigint;
  v_spent bigint;
begin
  if p_operation_id is null or length(p_operation_id) > 160 then
    raise exception 'A valid AI operation ID is required';
  end if;
  if not exists (
    select 1 from public.workspace_members
    where workspace_id = p_workspace_id and user_id = p_user_id and status = 'active'
  ) then
    raise exception 'Not authorised to spend workspace AI credits';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_workspace_id::text || ':' || p_operation_id, 0));

  select * into v_existing
  from public.workspace_ai_credit_transactions
  where workspace_id = p_workspace_id
    and kind = 'usage'
    and operation_id = p_operation_id;

  if found then
    if v_existing.actor_user_id is distinct from p_user_id then
      raise exception 'AI operation ID is not reusable by another user';
    end if;
    select balance into v_balance
    from public.workspace_ai_credit_accounts
    where workspace_id = p_workspace_id;
    return query select v_existing.id, v_balance, -v_existing.credits_delta;
    return;
  end if;

  select * into v_rate
  from public.billing_operation_rates
  where operation = p_operation and active;
  if not found then
    raise exception 'AI operation is not configured for billing';
  end if;

  v_amount := coalesce(p_credits, v_rate.credits);
  if v_amount is null or v_amount <= 0 then
    raise exception 'AI operation is not configured for billing';
  end if;

  -- Optional monthly ceiling for this workspace. Unset means no ceiling.
  select nullif(ws.settings ->> 'ai_monthly_credit_budget', '')::bigint
    into v_budget
    from public.workspace_settings ws
   where ws.workspace_id = p_workspace_id;

  if v_budget is not null and v_budget > 0 then
    select coalesce(sum(-t.credits_delta), 0)
      into v_spent
      from public.workspace_ai_credit_transactions t
     where t.workspace_id = p_workspace_id
       and t.kind = 'usage'
       and t.created_at >= date_trunc('month', now());

    if v_spent + v_amount > v_budget then
      raise exception using
        errcode = 'P0002',
        message = 'AI_BUDGET_EXCEEDED',
        detail = format('This workspace allows %s AI credits a month and has used %s.', v_budget, v_spent);
    end if;
  end if;

  insert into public.workspace_ai_credit_accounts (workspace_id)
  values (p_workspace_id)
  on conflict (workspace_id) do nothing;

  select balance into v_balance
  from public.workspace_ai_credit_accounts
  where workspace_id = p_workspace_id
  for update;
  if v_balance < v_amount then
    raise exception using errcode = 'P0002', message = 'INSUFFICIENT_AI_CREDITS';
  end if;

  update public.workspace_ai_credit_accounts
  set balance = balance - v_amount, updated_at = now()
  where workspace_id = p_workspace_id
  returning balance into v_balance;

  insert into public.workspace_ai_credit_transactions (
    workspace_id, actor_user_id, kind, credits_delta, balance_after,
    operation_id, description
  ) values (
    p_workspace_id, p_user_id, 'usage', -v_amount, v_balance,
    p_operation_id, coalesce(nullif(p_description, ''), p_operation)
  ) returning id into v_transaction_id;

  return query select v_transaction_id, v_balance, v_amount;
end;
$$;

-- Admin AI activity: ai_run_logs is service-role only (no RLS policies), so
-- platform admins read it through this gated definer function.
create or replace function public.admin_ai_activity(p_limit integer default 25)
returns table (
  id uuid,
  workspace_id uuid,
  conversation_id uuid,
  model text,
  rounds integer,
  tool_calls integer,
  outcome text,
  error text,
  started_at timestamptz,
  finished_at timestamptz,
  final_text text
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  return query
    select l.id, l.workspace_id, l.conversation_id, l.model, l.rounds,
           l.tool_calls, l.outcome, l.error, l.started_at, l.finished_at,
           left(coalesce(l.final_text, ''), 240)
      from public.ai_run_logs l
     order by l.started_at desc
     limit greatest(1, least(coalesce(p_limit, 25), 200));
end;
$$;

revoke all on function public.admin_ai_activity(integer) from public;
grant execute on function public.admin_ai_activity(integer) to authenticated;
