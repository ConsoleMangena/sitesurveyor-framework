-- Learning paths & learner analytics for the Academy.
--
-- 1. Courses gain an optional prerequisite: a course is locked until the
--    prerequisite's quiz is passed. The seeded "work" track becomes a real
--    path: projects → EO → market → assets. The lock is enforced in the UI
--    (pure helpers in src/lib/academy/paths.ts); progress rows are the source
--    of truth and stay RLS-scoped to their owner.
--
-- 2. admin_academy_analytics() gives platform admins per-course learner
--    stats (learners, passes, attempts, last activity), headline totals and
--    per-track drop-off, computed from academy_progress. Admin-gated like the
--    other admin_* RPCs.

alter table public.academy_courses
  add column if not exists prerequisite_id text
    references public.academy_courses(id) on delete set null;

comment on column public.academy_courses.prerequisite_id is 'Optional prerequisite course; the lesson stays locked until its quiz is passed.';

-- Seed the learning path on the shipped curriculum (idempotent).
update public.academy_courses set prerequisite_id = 'projects-jobs-quotes' where id = 'earth-observation' and prerequisite_id is null;
update public.academy_courses set prerequisite_id = 'earth-observation' where id = 'marketplace-transport' and prerequisite_id is null;
update public.academy_courses set prerequisite_id = 'marketplace-transport' where id = 'assets-schedule-time' and prerequisite_id is null;

create or replace function public.admin_academy_analytics()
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
    'totals', jsonb_build_object(
      'learners', (select count(distinct user_id) from public.academy_progress),
      'certificates', (select count(*) from public.academy_certificates),
      'avg_attempts', (select round(avg(attempts), 2) from public.academy_progress),
      'active_7d', (select count(distinct user_id) from public.academy_progress where completed_at > now() - interval '7 days'),
      'active_30d', (select count(distinct user_id) from public.academy_progress where completed_at > now() - interval '30 days')
    ),
    'courses', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', c.id,
        'title', c.title,
        'track', c.track,
        'published', c.published,
        'learners', coalesce(s.learners, 0),
        'passes', coalesce(s.passes, 0),
        'avg_attempts', s.avg_attempts,
        'max_attempts', coalesce(s.max_attempts, 0),
        'last_activity', s.last_activity
      ) order by c.track, c.sort, c.id), '[]'::jsonb)
      from public.academy_courses c
      left join lateral (
        select
          count(distinct ap.user_id) as learners,
          count(*) filter (where ap.quiz_score >= 100) as passes,
          round(avg(ap.attempts), 2) as avg_attempts,
          max(ap.attempts) as max_attempts,
          max(ap.completed_at) as last_activity
        from public.academy_progress ap
        where ap.lesson_id = c.id
      ) s on true
    ),
    'tracks', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'track', t.track,
        'courses', t.courses,
        'started', t.started,
        'completed', t.completed,
        'drop_off', greatest(t.started - t.completed, 0)
      ) order by t.track), '[]'::jsonb)
      from (
        select
          c.track,
          count(*) as courses,
          (select count(distinct ap.user_id)
             from public.academy_progress ap
             join public.academy_courses c2 on c2.id = ap.lesson_id
            where c2.track = c.track) as started,
          (select count(*) from (
             select ap.user_id
             from public.academy_progress ap
             join public.academy_courses c2 on c2.id = ap.lesson_id
            where c2.track = c.track and ap.quiz_score >= 100
            group by ap.user_id
            having count(*) >= (
              select count(*) from public.academy_courses c3
               where c3.track = c.track and c3.published
            )
           ) done) as completed
        from public.academy_courses c
        where c.published
        group by c.track
      ) t
    )
  ) into result;

  return result;
end;
$$;

grant execute on function public.admin_academy_analytics() to authenticated;

comment on function public.admin_academy_analytics() is 'Per-course learner stats, totals and per-track drop-off for the admin Academy panel. Platform admin only.';
