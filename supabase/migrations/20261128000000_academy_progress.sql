-- SiteSurveyor Academy: per-user lesson progress and issued certificates.
--
-- Lessons and quiz content live in the app (src/lib/academy/curriculum.ts);
-- only the user's own results are stored here. A lesson row exists once the
-- user passes that lesson's quiz (score >= pass mark), keeping the best score
-- and the attempt count. When every lesson is passed the client issues one
-- certificate row; the certificate number is the public handle anyone can
-- verify through the view below.

create table if not exists public.academy_progress (
  user_id uuid not null references auth.users(id) on delete cascade,
  lesson_id text not null,
  quiz_score int not null default 0,
  attempts int not null default 1,
  completed_at timestamptz not null default now(),
  primary key (user_id, lesson_id)
);

alter table public.academy_progress enable row level security;

create policy "Users read their own academy progress"
  on public.academy_progress for select
  to authenticated
  using (user_id = auth.uid());

create policy "Users record their own academy progress"
  on public.academy_progress for insert
  to authenticated
  with check (user_id = auth.uid());

create policy "Users update their own academy progress"
  on public.academy_progress for update
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create policy "Users delete their own academy progress"
  on public.academy_progress for delete
  to authenticated
  using (user_id = auth.uid());

grant select, insert, update, delete on public.academy_progress to authenticated;

-- One certificate per user, issued once and immutable from the client side.
create table if not exists public.academy_certificates (
  user_id uuid primary key references auth.users(id) on delete cascade,
  certificate_no text not null unique,
  issued_at timestamptz not null default now(),
  lessons_completed int not null,
  final_score int not null
);

alter table public.academy_certificates enable row level security;

create policy "Users read their own certificate"
  on public.academy_certificates for select
  to authenticated
  using (user_id = auth.uid());

create policy "Users issue their own certificate"
  on public.academy_certificates for insert
  to authenticated
  with check (user_id = auth.uid());

grant select, insert on public.academy_certificates to authenticated;

-- Public verification: anyone with a certificate number can confirm it is
-- genuine and when it was issued, without learning the holder's user id.
create or replace view public.academy_certificate_verify as
select certificate_no, issued_at, lessons_completed, final_score
from public.academy_certificates;

alter view public.academy_certificate_verify set (security_invoker = false);
grant select on public.academy_certificate_verify to anon, authenticated;

comment on table public.academy_progress is 'SiteSurveyor Academy: one row per passed lesson per user.';
comment on table public.academy_certificates is 'SiteSurveyor Academy: the single certificate a user can earn.';
