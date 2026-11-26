-- Daily notification email digest (edge function notification-digest).
--
-- Schedules the function at 07:00 UTC via pg_cron + pg_net. Both extensions
-- and the vault secret holding the service-role key are optional in this
-- repo's CI (migrations must apply from empty on a fresh database), so each
-- step is guarded: when pg_cron, pg_net or the vault secret is unavailable the
-- migration still succeeds and simply leaves the schedule unset — the function
-- can then be triggered manually or by an external scheduler.

do $$
begin
  create extension if not exists pg_cron with schema extensions;
  create extension if not exists pg_net with schema extensions;
exception when others then
  raise notice 'pg_cron/pg_net unavailable, digest schedule not created: %', sqlerrm;
  return;
end $$;

do $$
declare
  v_key text;
  v_project text := 'csjjmuexzuewqnopzbik';
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron not installed; digest schedule not created';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'notification-digest-daily') then
    perform cron.unschedule('notification-digest-daily');
  end if;
  -- The service-role key lives in the vault, never in this migration.
  select decrypted_secret into v_key
  from vault.decrypted_secrets
  where name = 'service_role_key'
  limit 1;
  if v_key is null then
    raise notice 'vault secret "service_role_key" missing; digest schedule not created';
    return;
  end if;
  perform cron.schedule(
    'notification-digest-daily',
    '0 7 * * *',
    format(
      'select net.http_post(url := %L, headers := jsonb_build_object(''Content-Type'', ''application/json'', ''Authorization'', ''Bearer %s''), body := ''{}''::jsonb);',
      'https://' || v_project || '.supabase.co/functions/v1/notification-digest',
      v_key
    )
  );
end $$;
