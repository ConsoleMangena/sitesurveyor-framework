-- Price the portfolio-ai generation as an AI operation, the same way `ai.chat`
-- and `satellite.survey` are priced, so it debits the workspace's existing
-- credit balance and shows up in the same transaction ledger. 5 credits
-- against 2 for a chat turn reflects one heavier structured-generation call
-- to the paid Mistral model (fail-closed: charged before the model runs,
-- refunded if the call fails).
insert into public.billing_operation_rates (operation, credits, estimated_cost, active)
values ('ai.portfolio', 5, 0.05, true)
on conflict (operation) do update
set credits = excluded.credits,
    estimated_cost = excluded.estimated_cost,
    active = true,
    updated_at = now();
