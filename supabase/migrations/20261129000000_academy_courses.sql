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

-- Seed the curriculum that shipped in code (idempotent).
insert into public.academy_courses (id, title, track, minutes, summary, steps, quiz, published, sort)
values
  ('workspace-overview', 'Your workspace at a glance', 'foundations', 4, 'The Home dashboard, the sidebar, the command menu and the theme switch — the five things you touch every day.', '["Home greets you with KPIs: active projects, outstanding billing, pending quotes and the next calibration. Each KPI opens its page.", "The sidebar groups pages under Work, Finances, People and Marketplace; the same entries live in the command menu.", "Press Ctrl+K (Cmd+K on macOS) to open the command menu and jump to any page by typing its name.", "Switch light and dark mode from the theme button in the top bar — the Earth Observation workbench follows the same theme."]'::jsonb, '[{"question": "Where do you see outstanding billing at a glance?", "options": ["The Home dashboard KPI", "The white paper", "The downloads page", "Admin audit"], "answer": 0, "explain": "Home shows active projects, outstanding billing, pending quotes and the next calibration as KPIs."}, {"question": "Which shortcut opens the command menu?", "options": ["Ctrl+K (Cmd+K on macOS)", "Ctrl+N", "Ctrl+S", "F5"], "answer": 0, "explain": "Ctrl+K / Cmd+K opens the command menu, which lists every workspace page."}, {"question": "Where is the light/dark theme switch?", "options": ["The theme button in the top bar", "Inside each invoice", "Only on the public site", "In the white paper appendix"], "answer": 0, "explain": "The top-bar theme button toggles light and dark mode for the whole app, workbench included."}]'::jsonb, true, 1),
  ('projects-jobs-quotes', 'Projects, jobs, quotes & invoices', 'work', 6, 'One record per job: create the project, run the work, quote it, invoice it, get paid.', '["Open Projects and create a project — quotes, files, schedules and Earth Observation surveys all hang off it.", "Inside a project, the Jobs tab lists the work items; update their status and record events as the work happens.", "Create a quote with the New quote button on Home or in Quotes. When the client accepts, issue the invoice from the Invoices view.", "Watch the statuses move: quotes go draft → sent → accepted, invoices go draft → sent → paid."]'::jsonb, '[{"question": "Where do you create a new quote?", "options": ["The New quote button on Home (or the Quotes page)", "Only in the admin console", "Inside the white paper", "On the public market"], "answer": 0, "explain": "The New quote button on Home opens the quote form in the Quotes view."}, {"question": "What happens when a quote is marked accepted?", "options": ["The workspace is notified, and the invoice is issued from Invoices", "The quote is deleted", "Credits are refunded automatically", "Nothing — status is cosmetic"], "answer": 0, "explain": "Accepting a quote notifies the workspace owner; the invoice is then created in the Invoices view."}, {"question": "Which statuses can an invoice move through?", "options": ["draft → sent → paid (or overdue)", "only draft", "open → closed → archived", "new → old → older"], "answer": 0, "explain": "Invoices track draft, sent, paid and overdue so outstanding billing is always visible."}]'::jsonb, true, 2),
  ('earth-observation', 'Earth Observation surveys', 'work', 7, 'Queue a satellite survey from a project, read the results in the workbench, and export a print-ready map.', '["Open a project, then Earth Observation → New survey. Surveys always belong to a project, so their results stay with it.", "Set the centre latitude/longitude and the observation extent (AOI) — the form shows the ground covered and the credit cost before you create anything.", "Check your credit balance in Billing & Payments; the console shows the price again before the run is queued.", "When the run completes, open the survey in the workbench: layers on the left, attribute table on the right, and Export map prints a PDF sheet in your coordinate system."]'::jsonb, '[{"question": "Where must you open Earth Observation from?", "options": ["A project", "The public market", "The downloads page", "The journal"], "answer": 0, "explain": "Surveys belong to a project — you open Earth Observation from the project''s Earth Observation tab."}, {"question": "When is the credit cost of a survey shown?", "options": ["Before the survey is created", "Only after the run finishes", "Only on the invoice", "Never"], "answer": 0, "explain": "The credit cost panel prices the survey from its type and area before you commit a single credit."}, {"question": "How do you take map results out of the workbench?", "options": ["Export map → print-ready PDF sheet", "Take a phone photo of the screen", "Copy the URL", "Ask an admin to email it"], "answer": 0, "explain": "Export map renders a print sheet — AOI, layers, scale bar, north arrow and grid in your CRS — as a PDF."}]'::jsonb, true, 3),
  ('marketplace-transport', 'Marketplace & transport', 'work', 5, 'Buy and sell on the market, react to listings, and hire transport for the field.', '["Browse the public market at /market: listings, details and reactions are public — anyone can like or react to an item, one reaction per person.", "In your workspace Marketplace you place orders, send inquiries and follow payments for what you buy or sell.", "For logistics open /transport to request and hire transport; business accounts coordinate crews from Dispatch.", "Reactions on listed items are the market''s signal — leave yours on the gear and services you trust."]'::jsonb, '[{"question": "Who can react to items on the public market?", "options": ["Anyone — even anonymous visitors", "Only platform admins", "Only users who bought the item", "Only business accounts"], "answer": 0, "explain": "The market is public: signed-in users and anonymous visitors (by device key) each get one reaction per item."}, {"question": "Where do your marketplace orders and inquiries live?", "options": ["The workspace Marketplace", "The public market page only", "Team chat", "The downloads page"], "answer": 0, "explain": "Your own orders, inquiries and payments are tracked in the workspace Marketplace view."}, {"question": "Where do you hire transport?", "options": ["The transport page at /transport", "Only by email", "In the white paper", "On the journal"], "answer": 0, "explain": "The transport page lists available transport and lets you request a hire."}]'::jsonb, true, 4),
  ('assets-schedule-time', 'Assets, calibration & time', 'work', 5, 'Keep equipment status and calibration current, and log the hours that turn into invoices.', '["Asset Management lists your equipment with a status — keep it current: available, deployed, maintenance, unavailable.", "Record calibrations against each asset; Home shows the next calibration date as a KPI so nothing runs out of calibration unnoticed.", "The Schedule view shows today''s job events; Time & Expenses logs hours and expenses against the work.", "Accurate assets and hours are what make the next quote honest."]'::jsonb, '[{"question": "Where are equipment statuses managed?", "options": ["Asset Management", "Settings", "Team chat", "The public market"], "answer": 0, "explain": "Asset Management is where equipment is registered and its status kept current."}, {"question": "Where is the next calibration shown?", "options": ["As a KPI on Home", "Only in printed reports", "In the journal", "Nowhere — you must remember"], "answer": 0, "explain": "Home shows the next calibration date and days remaining as a KPI."}, {"question": "Where do you log worked hours and expenses?", "options": ["Time & Expenses", "Quotes", "Contacts", "Downloads"], "answer": 0, "explain": "Time & Expenses is the ledger of hours and costs that feed your quotes and invoices."}]'::jsonb, true, 5),
  ('money-portfolio', 'Billing, credits & your portfolio', 'practice', 6, 'Credits pay for surveys and AI; your portfolio is the face the market sees.', '["Billing & Payments shows invoices, payment methods and your credit balance in one place.", "Earth Observation surveys and the SiteSurveyor AI assistant spend credits — the cost is always shown before you commit.", "Build your Professional Portfolio; the AI assistant improves the portfolio you have already filled in, and it needs credits to run.", "Invite teammates from Team and manage workspace details in Settings."]'::jsonb, '[{"question": "What spends SiteSurveyor credits?", "options": ["Earth Observation surveys and the AI assistant", "Viewing the Home dashboard", "Reading the white paper", "Switching the theme"], "answer": 0, "explain": "Surveys and AI operations are priced in credits, shown before you run them."}, {"question": "Where is your credit balance shown?", "options": ["Billing & Payments", "The journal", "The downloads page", "Admin audit only"], "answer": 0, "explain": "Billing & Payments carries the balance, invoices and payment methods."}, {"question": "What does the AI assistant do to your professional portfolio?", "options": ["Improves the portfolio you already filled in", "Deletes it and starts over", "Writes the white paper for you", "Nothing — it is decorative"], "answer": 0, "explain": "The assistant improves the portfolio you drafted; it never replaces your own content wholesale."}]'::jsonb, true, 6)
on conflict (id) do nothing;

comment on table public.academy_courses is 'SiteSurveyor Academy courses (lessons + quizzes), editable only by platform admins; published rows are public.';
