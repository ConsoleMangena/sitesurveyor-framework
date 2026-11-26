-- Remove the built-in seed ("dummy") Academy courses.
--
-- The curriculum that originally shipped as hard-coded seed rows
-- (20261129000000, re-asserted by 20261205000000) is placeholder content, not
-- real courses. Courses are now created exclusively by platform admins from
-- the admin panel, so the seed rows are deleted here — both from live
-- databases where they were still present and from fresh installs where the
-- older migrations insert them first. Admin-created courses (any other id)
-- are untouched.
--
-- academy_courses.prerequisite_id references this table with
-- "on delete set null", so prerequisites pointing at a removed seed course
-- are cleared automatically. academy_progress has no foreign key to
-- academy_courses, so progress rows for the removed lessons are deleted
-- explicitly to avoid orphans.

delete from public.academy_progress
where lesson_id in (
  'workspace-overview',
  'projects-jobs-quotes',
  'earth-observation',
  'marketplace-transport',
  'assets-schedule-time',
  'money-portfolio'
);

delete from public.academy_courses
where id in (
  'workspace-overview',
  'projects-jobs-quotes',
  'earth-observation',
  'marketplace-transport',
  'assets-schedule-time',
  'money-portfolio'
);
