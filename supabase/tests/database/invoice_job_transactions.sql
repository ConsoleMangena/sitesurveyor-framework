-- Transaction and authorization coverage. Run with: supabase db reset && supabase test db
begin;
create extension if not exists pgtap;
select plan(16);

insert into auth.users (id, email, instance_id, aud, role, raw_app_meta_data, raw_user_meta_data,
                        created_at, updated_at)
values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'finance@test.local', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', '{}', '{}', now(), now()),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'member@test.local', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', '{}', '{}', now(), now()),
  ('cccccccc-cccc-cccc-cccc-cccccccccccc', 'outsider@test.local', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', '{}', '{}', now(), now());
insert into public.workspaces (id, name, slug, type, owner_user_id)
values
  ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'Transactions', 'transactions-test', 'personal',
   'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', 'Other', 'transactions-other-test', 'personal',
   'cccccccc-cccc-cccc-cccc-cccccccccccc');
insert into public.workspace_members (workspace_id, user_id, role, status)
values
  ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'owner', 'active'),
  ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'member', 'active');

select set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select ok((select (public.create_invoice_with_items(
  'dddddddd-dddd-dddd-dddd-dddddddddddd',
  '{"invoice_number":"TX-1","workspace_id":"eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee","created_by":"cccccccc-cccc-cccc-cccc-cccccccccccc"}'::jsonb,
  '[{"description":"Survey","qty":1,"rate":100,"workspace_id":"eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee"}]'::jsonb
)->'invoice'->>'workspace_id') = 'dddddddd-dddd-dddd-dddd-dddddddddddd'),
  'create stamps the requested workspace server-side');
select ok((select (public.create_invoice_with_items(
  'dddddddd-dddd-dddd-dddd-dddddddddddd', '{"invoice_number":"TX-3"}'::jsonb, '[]'::jsonb
)->'invoice'->>'created_by') = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  'create stamps the authenticated creator server-side');
select ok((select jsonb_array_length(public.create_invoice_with_items(
  'dddddddd-dddd-dddd-dddd-dddddddddddd', '{"invoice_number":"TX-2"}'::jsonb,
  '[{"description":"One","qty":1,"rate":1},{"description":"Two","qty":2,"rate":2}]'::jsonb
)->'items') = 2), 'create returns both items in one response');

select throws_ok(
  $$select public.create_invoice_with_items(
    'dddddddd-dddd-dddd-dddd-dddddddddddd', '{"invoice_number":"TX-ROLLBACK"}'::jsonb,
    '[{"description":"Missing rate"}]'::jsonb)$$,
  '22002', null, 'create rejects malformed items');
select ok((select not exists (select 1 from public.invoices where invoice_number = 'TX-ROLLBACK')),
  'an item failure rolls back the invoice insert');

insert into public.invoices (workspace_id, invoice_number, created_by)
values ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'TX-REPLACE', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
insert into public.invoice_items (workspace_id, invoice_id, description, qty, rate)
values ('dddddddd-dddd-dddd-dddd-dddddddddddd',
        (select id from public.invoices where invoice_number = 'TX-REPLACE'), 'Original', 1, 10);
select throws_ok(
  $$select public.replace_invoice_items(
    'dddddddd-dddd-dddd-dddd-dddddddddddd',
    (select id from public.invoices where invoice_number = 'TX-REPLACE'),
    '[{"description":"Missing rate"}]'::jsonb)$$,
  '22002', null, 'replace rejects malformed replacements');
select ok((select description = 'Original' from public.invoice_items
           where invoice_id = (select id from public.invoices where invoice_number = 'TX-REPLACE')),
  'a replacement failure preserves the original item');
select ok((select jsonb_array_length(public.replace_invoice_items(
  'dddddddd-dddd-dddd-dddd-dddddddddddd',
  (select id from public.invoices where invoice_number = 'TX-REPLACE'), '[]'::jsonb)->'items') = 0),
  'replace accepts an empty item list');

select throws_ok(
  $$select public.replace_invoice_items(
    'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee',
    (select id from public.invoices where invoice_number = 'TX-REPLACE'), '[]'::jsonb)$$,
  '42501', null, 'replace rejects cross-workspace invoices');

select set_config('request.jwt.claim.sub', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', true);
select throws_ok(
  $$select public.create_invoice_with_items(
    'dddddddd-dddd-dddd-dddd-dddddddddddd', '{"invoice_number":"TX-NO-FINANCE"}'::jsonb, '[]'::jsonb)$$,
  '42501', null, 'ordinary members cannot create invoices');
select ok(not has_function_privilege('anon', 'public.create_invoice_with_items(uuid,jsonb,jsonb)', 'execute')
      and has_function_privilege('authenticated', 'public.create_invoice_with_items(uuid,jsonb,jsonb)', 'execute'),
      'invoice RPC execution is granted only to authenticated users');

insert into public.jobs (id, workspace_id, title, created_by)
values ('ffffffff-ffff-ffff-ffff-ffffffffffff', 'dddddddd-dddd-dddd-dddd-dddddddddddd',
        'Delete me', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
insert into public.survey_runs (id, workspace_id, created_by, project_id, latitude, longitude)
values
  ('01234567-89ab-cdef-0123-456789abcdef', 'dddddddd-dddd-dddd-dddd-dddddddddddd',
   'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'ffffffff-ffff-ffff-ffff-ffffffffffff', -19.5, 29.8),
  ('11234567-89ab-cdef-0123-456789abcdef', 'dddddddd-dddd-dddd-dddd-dddddddddddd',
   'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', null, -19.5, 29.8);
update public.survey_runs set client_name = 'Delete me'
where id = '11234567-89ab-cdef-0123-456789abcdef';
insert into public.survey_targets (run_id, workspace_id, category, rank, latitude, longitude)
values ('01234567-89ab-cdef-0123-456789abcdef', 'dddddddd-dddd-dddd-dddd-dddddddddddd',
        'water', 1, -19.5, 29.8);
insert into public.survey_deliverables (run_id, workspace_id, kind, storage_path, content_type)
values ('01234567-89ab-cdef-0123-456789abcdef', 'dddddddd-dddd-dddd-dddd-dddddddddddd',
        'map', 'workspace/run/map.png', 'image/png');
insert into public.job_events (workspace_id, job_id, title, event_date)
values ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'ffffffff-ffff-ffff-ffff-ffffffffffff',
        'Visit', current_date);
select public.delete_job_transaction('dddddddd-dddd-dddd-dddd-dddddddddddd',
                                     'ffffffff-ffff-ffff-ffff-ffffffffffff', 'Delete me');
select ok(not exists (select 1 from public.jobs where id = 'ffffffff-ffff-ffff-ffff-ffffffffffff')
      and not exists (select 1 from public.job_events
                      where job_id = 'ffffffff-ffff-ffff-ffff-ffffffffffff')
      and not exists (select 1 from public.survey_runs
                      where id in ('01234567-89ab-cdef-0123-456789abcdef',
                                   '11234567-89ab-cdef-0123-456789abcdef'))
      and not exists (select 1 from public.survey_targets
                      where run_id = '01234567-89ab-cdef-0123-456789abcdef')
      and not exists (select 1 from public.survey_deliverables
                      where run_id = '01234567-89ab-cdef-0123-456789abcdef'),
      'job deletion removes related records and both legacy survey links');

insert into public.jobs (id, workspace_id, title, created_by)
values ('22222222-2222-4222-8222-222222222222', 'dddddddd-dddd-dddd-dddd-dddddddddddd',
        'Keep me', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
select throws_ok(
  $$select public.delete_job_transaction(
    'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', '22222222-2222-4222-8222-222222222222')$$,
  '42501', null, 'job deletion rejects the wrong workspace');
select ok(exists (select 1 from public.jobs where id = '22222222-2222-4222-8222-222222222222'),
      'cross-workspace deletion leaves the job intact');
select throws_ok(
  $$select public.delete_job_transaction(
    'dddddddd-dddd-dddd-dddd-dddddddddddd', '22222222-2222-4222-8222-222222222222')$$,
  'P0002', null, 'job deletion reports a missing job clearly');
select throws_ok(
  $$select public.delete_job_transaction(
    'dddddddd-dddd-dddd-dddd-dddddddddddd', '33333333-3333-4333-8333-333333333333')$$,
  'P0002', null, 'job deletion reports an unknown job clearly');

select * from finish();
rollback;
