-- Rich course content for the Academy admin editor.
--
-- academy_courses keeps its original columns (steps + quiz) and gains:
--   level        — beginner | intermediate | advanced
--   tags         — jsonb array of strings, shown on the lesson card
--   video_url    — hero video (YouTube or any https URL), embedded on /academy
--   video_title  — caption shown above the embed
--   blocks       — jsonb array of structured content blocks (see below)
--   resources    — jsonb array of { label, url } download/external links
--
-- Block shapes (discriminated by "type"):
--   { "type": "paragraph", "text": string }
--   { "type": "heading",   "text": string }
--   { "type": "list",      "items": string[] }
--   { "type": "video",     "url": string, "title"?: string }
--   { "type": "image",     "url": string, "caption"?: string }
--   { "type": "callout",   "tone": "info" | "warning" | "success", "text": string }
--
-- All writes stay behind the existing platform-admin RLS policy on
-- academy_courses; nothing here widens access.

alter table public.academy_courses
  add column if not exists level text not null default 'beginner'
    check (level in ('beginner', 'intermediate', 'advanced')),
  add column if not exists tags jsonb not null default '[]'::jsonb,
  add column if not exists video_url text,
  add column if not exists video_title text not null default '',
  add column if not exists blocks jsonb not null default '[]'::jsonb,
  add column if not exists resources jsonb not null default '[]'::jsonb;

comment on column public.academy_courses.blocks is 'Structured lesson content blocks; see migration 20261130000000 for the block schema.';
comment on column public.academy_courses.resources is 'jsonb array of { label, url } external links shown under the lesson.';
