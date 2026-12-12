-- Second-factor enforcement in the database.
--
-- The app asks for a code (SecondFactorGate), but a client-side gate is a
-- convenience: a stolen session can call PostgREST directly. The `aal` claim in
-- the JWT is the part the database can read, so this is where the rule lives.
--
-- The rule has to be conditional or it would be a lockout: an account with no
-- enrolled factor has no way to reach `aal2`, so enforcement only bites accounts
-- that have a verified factor and a session that has not satisfied it yet.
-- Nobody loses access by not opting in; everybody who opts in is covered on
-- every request, not just the ones that render a screen.
--
-- Restrictive policies AND with the existing permissive ones, so this can be
-- added beside the current rules instead of rewriting them.
--
-- Recovery: a user who loses the phone cannot reach `aal2` on their own. The
-- documented path is a platform admin deleting the row from `auth.mfa_factors`
-- for that account, which drops them back to a single factor, after which the
-- gate stops asking. Without that path, this migration would be a trapdoor.

create or replace function public.second_factor_pending()
returns boolean
language sql
stable
security definer
set search_path = public, auth, pg_temp
as $$
  select
    -- A session that has not presented a second factor...
    coalesce(auth.jwt() ->> 'aal', 'aal1') is distinct from 'aal2'
    -- ...is held back only if the account actually has one to present.
    and exists (
      select 1
      from auth.mfa_factors factor
      where factor.user_id = auth.uid()
        and factor.status = 'verified'
    );
$$;

comment on function public.second_factor_pending() is
  'True when the caller has a verified second factor and this session has not satisfied it. Restrictive policies use it to hold aal1 sessions back without locking out accounts that never enrolled a factor.';

revoke all on function public.second_factor_pending() from public, anon;
grant execute on function public.second_factor_pending() to authenticated;

-- The tables whose contents are the client's business: what they are working on,
-- what the engine found, and what the field confirmed. The rest of the app can
-- wait for the code; this is the data that must not travel on a password alone.
do $$
declare
  target text;
begin
  foreach target in array array['projects', 'survey_runs', 'eo_outcomes']
  loop
    execute format(
      'drop policy if exists %I on public.%I',
      target || '_needs_second_factor', target
    );
    execute format(
      'create policy %I on public.%I as restrictive for all to authenticated '
      || 'using (not public.second_factor_pending()) '
      || 'with check (not public.second_factor_pending())',
      target || '_needs_second_factor', target
    );
  end loop;
end $$;
