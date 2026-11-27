-- Academy page-by-page reading points.
--
-- "Start course" walks a learner through a course one full page at a time
-- (the overview, then each submodule). Finishing a page awards points, stored
-- on the user's own academy_progress row for that page:
--   lesson_id = "<courseId>#page-<index>", points = points earned so far.
-- Page rows carry quiz_score 0, so they never count as a passed quiz and never
-- affect certificate eligibility — points are a reading reward, quizzes remain
-- the mastery gate. The existing per-user RLS policies already cover the new
-- column (table-level grants and policies are unchanged).

alter table public.academy_progress
  add column if not exists points integer not null default 0
    check (points >= 0);

comment on column public.academy_progress.points is 'Academy reading points earned by finishing course pages (lesson_id "<courseId>#page-<n>").';
