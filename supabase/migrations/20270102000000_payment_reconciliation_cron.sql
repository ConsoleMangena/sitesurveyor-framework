-- Payments settle without the buyer's browser, and the digest reaches this project.
--
-- Two schedules live here:
--
-- 1. pesepay-reconcile (hourly) -- asks the payment gateway about every order
--    still pending and settles it. Before this, a deposit or an invoice only
--    completed if the buyer's browser came back to the app; closing the tab
--    after paying left the money in limbo until someone reconciled by hand.
--
-- 2. notification-digest-daily (07:00 UTC) -- recreated because the original
--    migration hardcoded project ref csjjmuexzuewqnopzbik, which is not this
--    project: the daily POST never reached the function, so no digest could run
--    however healthy the function itself was.
--
-- Both need pg_cron, pg_net and the service-role key in the vault. Each step is
-- guarded so this migration still applies on a database without them (CI builds
-- from empty), leaving the schedules unset rather than failing.

do $$
begin
  create extension if not exists pg_cron with schema extensions;
  create extension if not exists pg_net with schema extensions;
exception when others then
  raise notice 'pg_cron/pg_net unavailable, payment and digest schedules not created: %', sqlerrm;
  return;
end $$;

do $$
declare
  v_key text;
  v_base text;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron not installed; payment and digest schedules not created';
    return;
  end if;

  -- The service-role key lives in the vault, never in this migration.
  select decrypted_secret into v_key
  from vault.decrypted_secrets
  where name = 'service_role_key'
  limit 1;
  if v_key is null then
    raise notice 'vault secret "service_role_key" missing; payment and digest schedules not created';
    return;
  end if;

  -- Prefer a project_url secret (set per environment); otherwise this project.
  select decrypted_secret into v_base
  from vault.decrypted_secrets
  where name = 'project_url'
  limit 1;
  v_base := coalesce(nullif(trim(v_base), ''), 'https://synjfveewyoyuwytaasr.supabase.co');

  if exists (select 1 from cron.job where jobname = 'pesepay-reconcile-hourly') then
    perform cron.unschedule('pesepay-reconcile-hourly');
  end if;
  perform cron.schedule(
    'pesepay-reconcile-hourly',
    '7 * * * *',
    format(
      'select net.http_post(url := %L, headers := jsonb_build_object(''Content-Type'', ''application/json'', ''Authorization'', ''Bearer %s''), body := %L::jsonb);',
      v_base || '/functions/v1/pesepay',
      v_key,
      '{"action":"reconcile"}'
    )
  );

  if exists (select 1 from cron.job where jobname = 'notification-digest-daily') then
    perform cron.unschedule('notification-digest-daily');
  end if;
  perform cron.schedule(
    'notification-digest-daily',
    '0 7 * * *',
    format(
      'select net.http_post(url := %L, headers := jsonb_build_object(''Content-Type'', ''application/json'', ''Authorization'', ''Bearer %s''), body := ''{}''::jsonb);',
      v_base || '/functions/v1/notification-digest',
      v_key
    )
  );
end $$;
