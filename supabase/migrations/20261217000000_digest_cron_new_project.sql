-- Re-point the daily notification-digest cron at the current project
-- (the project was recreated; the previous migration hardcoded the old ref).
-- Same guards as 20261212000000_notification_digest_cron.sql: succeeds even
-- when pg_cron/pg_net or the vault secret are unavailable.

do $$
begin
  create extension if not exists pg_cron with schema extensions;
  create extension if not exists pg_net with schema extensions;
exception when others then
  raise notice 'pg_cron/pg_net unavailable, digest schedule not re-pointed: %', sqlerrm;
  return;
end $$;

do $$
declare
  v_key text;
  v_project text := 'sqkvhbzgbifvysfhxvrd';
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron not installed; digest schedule not re-pointed';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'notification-digest-daily') then
    perform cron.unschedule('notification-digest-daily');
  end if;
  select decrypted_secret into v_key
  from vault.decrypted_secrets
  where name = 'service_role_key'
  limit 1;
  if v_key is null then
    raise notice 'vault secret "service_role_key" missing; digest schedule not re-pointed';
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
