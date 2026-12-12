-- Retire the survey-run status webhook.
--
-- The "Survey status webhook URL" field in workspace settings is gone, so the
-- pg_net trigger it configured can only keep POSTing to URLs nobody can manage
-- from the app any more. Dropping the trigger and its function ends the
-- mechanism; the saved values are cleared so a future re-introduction starts
-- from nothing instead of silently firing at a forgotten endpoint.
--
-- pg_net itself stays: the notification digest cron uses net.http_post.
--
-- Re-creating the pair, if ever wanted, is a copy of the original definition in
-- 20261213000000_eo_engine_v2.sql.

drop trigger if exists survey_run_webhook on public.survey_runs;
drop function if exists public.notify_survey_run_webhook();

update public.workspace_settings
   set settings = settings - 'webhook_url'
 where settings ? 'webhook_url';
