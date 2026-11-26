-- Submodules for Academy courses.
--
-- A course body can be split into ordered submodules (e.g. a management
-- course split into "People", "Money" and "Delivery"), each with its own
-- title, summary and content blocks. Stored as a jsonb array:
--   [{ "id": "sm-1", "title": "…", "summary": "…", "blocks": [ … ] }]
-- Block shapes are the same as academy_courses.blocks (see migration
-- 20261130000000). Empty array means the course has no submodules and renders
-- its top-level blocks only — existing courses are unaffected.

alter table public.academy_courses
  add column if not exists submodules jsonb not null default '[]'::jsonb;

comment on column public.academy_courses.submodules is 'Ordered submodules: jsonb array of { id, title, summary, blocks } with the same block schema as academy_courses.blocks.';
