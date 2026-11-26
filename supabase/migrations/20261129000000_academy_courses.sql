-- Academy courses are platform content: only platform administrators may
-- create, edit, publish or delete them, through the admin panel
-- (?view=admin_academy). Everyone — including anonymous visitors — may read
-- the published ones, which is what the public /academy page renders.
--
-- The table is seeded from the curriculum that shipped in code, so existing
-- progress rows (academy_progress.lesson_id) keep matching.

create table if not exists public.academy_courses (
  id text primary key,
  title text not null,
  track text not null default 'general',
  minutes int not null default 5 check (minutes > 0),
  summary text not null default '',
  steps jsonb not null default '[]'::jsonb,
  quiz jsonb not null default '[]'::jsonb,
  published boolean not null default false,
  sort int not null default 0,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.academy_courses enable row level security;

create policy "Anyone can read published academy courses"
  on public.academy_courses for select
  to anon, authenticated
  using (published = true);

create policy "Platform admins manage academy courses"
  on public.academy_courses for all
  to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

grant select on public.academy_courses to anon, authenticated;
grant insert, update, delete on public.academy_courses to authenticated;

create trigger academy_courses_updated_at
  before update on public.academy_courses
  for each row execute function public.set_updated_at();

-- Admin controls over certificates and learner progress.
create policy "Platform admins revoke certificates"
  on public.academy_certificates for delete
  to authenticated
  using (public.is_platform_admin());

create policy "Platform admins reset academy progress"
  on public.academy_progress for delete
  to authenticated
  using (public.is_platform_admin());

-- Admin-only listing of issued certificates, with the holder's identity.
create or replace function public.admin_academy_certificates()
returns table (
  certificate_no text,
  holder_email text,
  holder_name text,
  issued_at timestamptz,
  lessons_completed int,
  final_score int,
  progress_lessons int,
  user_id uuid
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Platform administrator access required';
  end if;

  return query
    select
      c.certificate_no,
      p.email,
      p.full_name,
      c.issued_at,
      c.lessons_completed,
      c.final_score,
      (select count(*)::int from public.academy_progress ap where ap.user_id = c.user_id),
      c.user_id
    from public.academy_certificates c
    left join public.profiles p on p.id = c.user_id
    order by c.issued_at desc;
end;
$$;

grant execute on function public.admin_academy_certificates() to authenticated;

-- Headline numbers for the admin overview: course counts and Academy uptake.
create or replace function public.admin_academy_stats()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  result jsonb;
begin
  if not public.is_platform_admin() then
    raise exception 'Platform administrator access required';
  end if;

  select jsonb_build_object(
    'courses', (select count(*) from public.academy_courses),
    'courses_published', (select count(*) from public.academy_courses where published),
    'courses_draft', (select count(*) from public.academy_courses where not published),
    'learners', (select count(distinct user_id) from public.academy_progress),
    'certificates_issued', (select count(*) from public.academy_certificates)
  ) into result;

  return result;
end;
$$;

grant execute on function public.admin_academy_stats() to authenticated;

comment on table public.academy_courses is 'SiteSurveyor Academy courses (lessons + quizzes), editable only by platform admins; published rows are public.';
