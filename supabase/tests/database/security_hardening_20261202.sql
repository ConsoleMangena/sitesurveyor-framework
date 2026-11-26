-- Pins two gates from the 20261202000000 security-hardening migration:
--   1. admin_workspace_summary() must raise for a non-admin caller;
--   2. notifications INSERT must require actor_id = auth.uid().
--
-- Run with: supabase start && supabase db reset && supabase test db
-- (same convention as the other files in this folder; replayed against the
-- hosted database inside begin; ... rollback; when no Docker daemon is up).

begin;
create extension if not exists pgtap;

select plan(4);

insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  ('11111111-1111-1111-1111-111111111111', 'authenticated', 'authenticated',
   'member@example.com', '{"provider":"email","providers":["email"]}'::jsonb,
   '{"sub":"1"}'::jsonb, now(), now()),
  ('22222222-2222-2222-2222-222222222222', 'authenticated', 'authenticated',
   'admin@example.com', '{"provider":"email","providers":["email"]}'::jsonb,
   '{"sub":"2"}'::jsonb, now(), now());

update public.profiles set is_platform_admin = false where id = '11111111-1111-1111-1111-111111111111';
update public.profiles set is_platform_admin = true  where id = '22222222-2222-2222-2222-222222222222';

-- 1. Non-admin caller is rejected; platform admin gets a jsonb object.
select throws_ok(
  $$select public.admin_workspace_summary('00000000-0000-0000-0000-000000000000')$$,
  'Only platform administrators may access workspace summaries.',
  'admin_workspace_summary raises for a non-admin'
);

set local role authenticated;
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
select is(
  jsonb_typeof(public.admin_workspace_summary('00000000-0000-0000-0000-000000000000')),
  'object',
  'admin_workspace_summary returns an object for a platform admin'
);
reset role;

-- 2. notifications insert requires actor_id = auth.uid().
insert into public.workspaces (id, name, type, owner_user_id)
values ('aaaa0000-0000-0000-0000-000000000001', 'Gate WS', 'personal', '11111111-1111-1111-1111-111111111111')
on conflict (id) do nothing;
insert into public.workspace_members (workspace_id, user_id, role, status)
values ('aaaa0000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'owner', 'active'),
       ('aaaa0000-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'member', 'active')
on conflict do nothing;

set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';

select throws_ok(
  $$insert into public.notifications (workspace_id, user_id, title, actor_id)
    values ('aaaa0000-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'forged', '22222222-2222-2222-2222-222222222222')$$,
  '42501',
  'notifications insert with another user as actor_id is rejected'
);

select lives_ok(
  $$insert into public.notifications (workspace_id, user_id, title)
    values ('aaaa0000-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'legit note')$$,
  'notifications insert with actor_id defaulting to the caller succeeds'
);

reset role;

select finish();
rollback;
