-- Worker claim fencing. Run with: supabase start && supabase db reset && supabase test db
begin;
create extension if not exists pgtap;
select plan(23);

insert into auth.users (id, email, instance_id, aud, role, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values (
  'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'fencing@test.local', '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', '{"provider":"email","providers":["email"]}'::jsonb,
  '{}'::jsonb, now(), now()
);
insert into public.workspaces (id, name, slug, type, owner_user_id)
values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'Fencing Test', 'fencing-test', 'personal',
        'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
insert into public.workspace_members (workspace_id, user_id, role, status)
values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'owner', 'active');
insert into public.workspace_ai_credit_accounts (workspace_id, balance)
values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 100);

insert into public.survey_runs (id, workspace_id, created_by, latitude, longitude, status)
values
  ('cccccccc-cccc-cccc-cccc-ccccccccccc1', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
   'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', -19.5, 29.8, 'queued'),
  ('cccccccc-cccc-cccc-cccc-ccccccccccc2', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
   'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', -20.2, 30.4, 'queued'),
  ('cccccccc-cccc-cccc-cccc-ccccccccccc3', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
   'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', -18.2, 31.4, 'queued');
-- Make claim ordering deterministic: Postgres does not promise insertion order for ties.
update public.survey_runs set created_at = now() - interval '3 minutes'
where id = 'cccccccc-cccc-cccc-cccc-ccccccccccc1';
update public.survey_runs set created_at = now() - interval '2 minutes'
where id = 'cccccccc-cccc-cccc-cccc-ccccccccccc2';
update public.survey_runs set created_at = now() - interval '1 minute'
where id = 'cccccccc-cccc-cccc-cccc-ccccccccccc3';

-- Charge run 1 so a stale failure can be checked for an erroneous refund as well.
select public.charge_satellite_survey(
  'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  'cccccccc-cccc-cccc-cccc-ccccccccccc1', 'Fencing test', array['water'], 0.12, -19.5
);

select ok((select worker_id = 'worker-a' and status = 'acquiring' from public.survey_runs
           where id = 'cccccccc-cccc-cccc-cccc-ccccccccccc1'),
          'claim stores the worker token');
select public.update_survey_run_progress(
  'cccccccc-cccc-cccc-cccc-ccccccccccc1', 'worker-a', 'Scoring', 40, 'surveying');
select ok((select status = 'surveying' and progress = 40 and stage = 'Scoring'
           from public.survey_runs where id = 'cccccccc-cccc-cccc-cccc-ccccccccccc1'),
          'the owner can report progress in a working state');

-- Simulate a dead worker, then reclaim its run with a new token.
update public.survey_runs set claimed_at = now() - interval '2 hours'
where id = 'cccccccc-cccc-cccc-cccc-ccccccccccc1';
select ok((select worker_id = 'worker-b' and status = 'acquiring'
           from public.claim_next_survey_run('worker-b')
           where id = 'cccccccc-cccc-cccc-cccc-ccccccccccc1'),
          'a timed-out claim is reassigned to a new worker');

insert into public.survey_targets (run_id, workspace_id, category, rank, latitude, longitude, readout)
values ('cccccccc-cccc-cccc-cccc-ccccccccccc1', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
        'water', 1, -19.5, 29.8, 'new owner result');

select throws_ok(
  $$select public.update_survey_run_progress('cccccccc-cccc-cccc-cccc-ccccccccccc1',
      'worker-a', 'Stale progress', 99, 'publishing')$$,
  '42501', 'Stale survey worker claim for run cccccccc-cccc-cccc-cccc-ccccccccccc1',
  'a stale worker cannot report progress');
select throws_ok(
  $$select public.publish_survey_run('cccccccc-cccc-cccc-cccc-ccccccccccc1',
      'worker-a', '{"stale":true}'::jsonb, '[]'::jsonb, '[]'::jsonb)$$,
  '42501', 'Stale survey worker claim for run cccccccc-cccc-cccc-cccc-ccccccccccc1',
  'a stale worker cannot publish');
select throws_ok(
  $$select public.fail_survey_run('cccccccc-cccc-cccc-cccc-ccccccccccc1',
      'worker-a', 'stale failure')$$,
  '42501', 'Stale survey worker claim for run cccccccc-cccc-cccc-cccc-ccccccccccc1',
  'a stale worker cannot fail the new owner run');

select ok((select status = 'acquiring' and progress = 0 and stage = 'Claimed by worker'
           and result is null and worker_id = 'worker-b'
           from public.survey_runs where id = 'cccccccc-cccc-cccc-cccc-ccccccccccc1'),
          'all stale mutations leave the reclaimed run unchanged');
select ok((select count(*) = 1 and min(readout) = 'new owner result'
           from public.survey_targets where run_id = 'cccccccc-cccc-cccc-cccc-ccccccccccc1'),
          'a stale publish does not delete the new owner children');
select ok((select balance from public.workspace_ai_credit_accounts
           where workspace_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb') < 100,
          'a stale failure does not refund the run');

-- Queued and terminal runs are not active claims, even with a matching token.
select throws_ok(
  $$select public.update_survey_run_progress('cccccccc-cccc-cccc-cccc-ccccccccccc2',
      'worker-a', 'Not claimed', 1)$$,
  '42501', 'Stale survey worker claim for run cccccccc-cccc-cccc-cccc-ccccccccccc2',
  'a queued run rejects progress');

select public.claim_next_survey_run('worker-c');
select public.publish_survey_run(
  'cccccccc-cccc-cccc-cccc-ccccccccccc2', 'worker-c', '{"complete":true}'::jsonb,
  '[{"category":"water","rank":1,"latitude":-20.2,"longitude":30.4}]'::jsonb,
  '[{"kind":"groundwater_map","storage_path":"workspace/run/map.png"}]'::jsonb);
select ok((select status = 'succeeded' and progress = 100 and result = '{"complete":true}'::jsonb
           from public.survey_runs where id = 'cccccccc-cccc-cccc-cccc-ccccccccccc2'),
          'the active owner can publish atomically');
select ok((select count(*) = 1 from public.survey_targets
           where run_id = 'cccccccc-cccc-cccc-cccc-ccccccccccc2')
          and (select count(*) = 1 from public.survey_deliverables
           where run_id = 'cccccccc-cccc-cccc-cccc-ccccccccccc2'),
          'publishing writes targets and deliverables together');
select throws_ok(
  $$select public.publish_survey_run('cccccccc-cccc-cccc-cccc-ccccccccccc2',
      'worker-c', '{"replacement":true}'::jsonb, '[]'::jsonb, '[]'::jsonb)$$,
  '42501', 'Stale survey worker claim for run cccccccc-cccc-cccc-cccc-ccccccccccc2',
  'even the previous owner cannot republish after success');
select throws_ok(
  $$select public.fail_survey_run('cccccccc-cccc-cccc-cccc-ccccccccccc2',
      'worker-c', 'late failure')$$,
  '42501', 'Stale survey worker claim for run cccccccc-cccc-cccc-cccc-ccccccccccc2',
  'a terminal success cannot be demoted to failed');

select public.fail_survey_run('cccccccc-cccc-cccc-cccc-ccccccccccc3', 'worker-c', 'engine failed');
select ok((select status = 'failed' and error_message = 'engine failed'
           from public.survey_runs where id = 'cccccccc-cccc-cccc-cccc-ccccccccccc3'),
          'the active owner can record failure');
select throws_ok(
  $$select public.fail_survey_run('cccccccc-cccc-cccc-cccc-ccccccccccc3',
      'worker-c', 'duplicate failure')$$,
  '42501', 'Stale survey worker claim for run cccccccc-cccc-cccc-cccc-ccccccccccc3',
  'an already failed run rejects a second failure');

select ok(has_function_privilege('service_role',
  'public.update_survey_run_progress(uuid, text, text, integer, text)', 'execute')
  and has_function_privilege('service_role',
  'public.publish_survey_run(uuid, text, jsonb, jsonb, jsonb)', 'execute')
  and has_function_privilege('service_role', 'public.fail_survey_run(uuid, text, text)', 'execute'),
  'service role can execute all fenced RPCs');
select ok(not has_function_privilege('authenticated',
  'public.update_survey_run_progress(uuid, text, text, integer, text)', 'execute')
  and not has_function_privilege('anon',
  'public.publish_survey_run(uuid, text, jsonb, jsonb, jsonb)', 'execute'),
  'browser roles cannot execute worker mutations');
select ok(not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and (
    p.oid = to_regprocedure('public.update_survey_run_progress(uuid, text, integer, text)')
    or p.oid = to_regprocedure('public.publish_survey_run(uuid, jsonb, jsonb, jsonb)')
    or p.oid = to_regprocedure('public.fail_survey_run(uuid, text)'))),
  'the old unfenced overloads are removed');
select throws_ok(
  $$select public.fail_survey_run('cccccccc-cccc-cccc-cccc-ccccccccccc1', null, 'missing token')$$,
  '42501', 'Stale survey worker claim for run cccccccc-cccc-cccc-cccc-ccccccccccc1',
  'a missing claim token fails closed');

-- Queue priority: a higher-priority run claims before older normal-priority runs,
-- and equal priority falls back to first-in-first-out.
insert into public.survey_runs (id, workspace_id, created_by, latitude, longitude, status, priority)
values
  ('cccccccc-cccc-cccc-cccc-ccccccccccc4', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
   'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', -21.0, 28.0, 'queued', 50),
  ('cccccccc-cccc-cccc-cccc-ccccccccccc5', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
   'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', -21.5, 28.5, 'queued', 0),
  ('cccccccc-cccc-cccc-cccc-ccccccccccc6', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
   'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', -22.0, 27.5, 'queued', 0);
update public.survey_runs set created_at = now() - interval '10 minutes'
where id = 'cccccccc-cccc-cccc-cccc-ccccccccccc4';
update public.survey_runs set created_at = now() - interval '5 minutes'
where id = 'cccccccc-cccc-cccc-cccc-ccccccccccc5';
update public.survey_runs set created_at = now() - interval '1 minute'
where id = 'cccccccc-cccc-cccc-cccc-ccccccccccc6';

select ok((public.claim_next_survey_run('worker-p1')->>'id') = 'cccccccc-cccc-cccc-cccc-ccccccccccc4',
          'a high-priority run claims before older normal-priority runs');
select ok((public.claim_next_survey_run('worker-p2')->>'id') = 'cccccccc-cccc-cccc-cccc-ccccccccccc5',
          'equal priority claims first-in-first-out');
select ok((public.claim_next_survey_run('worker-p3')->>'id') = 'cccccccc-cccc-cccc-cccc-ccccccccccc6',
          'the last queued run is still claimable');

select * from finish();
rollback;
