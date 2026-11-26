-- Workspace templates: "start as a surveying firm / land developer / NGO"
-- presets that pre-create sample projects, assets and a draft quote.
--
-- Templates are platform content (admin-managed, readable by everyone so the
-- picker can render). Applying one is a SECURITY DEFINER RPC gated on workspace
-- membership; the applied template id is recorded on workspace_onboarding so a
-- template can only be applied once per workspace (idempotent).
--
-- Payload shape:
--   {
--     "projects": [{ "name": text, "description"?: text, "status"?: project_status }],
--     "assets":   [{ "name": text, "kind"?: asset_kind, "category"?: text,
--                    "make"?: text, "model"?: text }],
--     "quotes":   [{ "project": <project name>, "quote_number": text,
--                    "total"?: numeric, "currency_code"?: text, "notes"?: text }]
--   }

create table if not exists public.workspace_templates (
  id text primary key,
  label text not null,
  description text not null default '',
  icon text not null default 'sparkles',
  sort int not null default 0,
  active boolean not null default true,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.workspace_templates enable row level security;

create policy "Anyone can read active workspace templates"
  on public.workspace_templates for select
  to anon, authenticated
  using (active = true);

create policy "Platform admins manage workspace templates"
  on public.workspace_templates for all
  to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

grant select on public.workspace_templates to anon, authenticated;
grant insert, update, delete on public.workspace_templates to authenticated;

create trigger workspace_templates_updated_at
  before update on public.workspace_templates
  for each row execute function public.set_updated_at();

-- Record which template a workspace already applied.
alter table public.workspace_onboarding
  add column if not exists applied_template_id text
    references public.workspace_templates(id) on delete set null;

insert into public.workspace_templates (id, label, description, icon, sort, payload) values
  ('surveying-firm', 'Surveying firm', 'Topographic and cadastral work: a starter project, core instruments and a first client quote.', 'survey', 1,
   '{"projects": [
       {"name": "Topographic survey — Phase 1", "description": "Boundary and topo capture for the client site.", "status": "active"},
       {"name": "Cadastral verification", "description": "Deed-plan checks against the field survey."}
     ],
     "assets": [
       {"name": "Total station", "kind": "instrument", "category": "Surveying", "make": "", "model": ""},
       {"name": "GNSS rover kit", "kind": "instrument", "category": "Surveying"},
       {"name": "Survey vehicle", "kind": "vehicle", "category": "Transport"}
     ],
     "quotes": [
       {"project": "Topographic survey — Phase 1", "quote_number": "Q-0001", "total": 0, "currency_code": "USD", "notes": "Draft quote for the Phase 1 topo — fill in the line items and send it."}
     ]}'::jsonb),
  ('land-developer', 'Land developer', 'Subdivision and earthworks: layout projects, drone kit and a monitoring survey quote.', 'building', 2,
   '{"projects": [
       {"name": "Subdivision layout — Block 12", "description": "Pegging and layout for the new block.", "status": "active"},
       {"name": "Bulk earthworks monitoring", "description": "Weekly EO change detection on the cut/fill areas."}
     ],
     "assets": [
       {"name": "Survey drone", "kind": "equipment", "category": "Aerial"},
       {"name": "RTK base station", "kind": "instrument", "category": "Surveying"}
     ],
     "quotes": [
       {"project": "Subdivision layout — Block 12", "quote_number": "Q-0001", "total": 0, "currency_code": "USD", "notes": "Draft layout quote — add pegging and drawing line items."}
     ]}'::jsonb),
  ('ngo-field', 'NGO / field program', 'Community surveys and rapid mapping: water points, flood extent, field kit.', 'globe', 3,
   '{"projects": [
       {"name": "Community water-point survey", "description": "Condition and access survey of village water points.", "status": "active"},
       {"name": "Flood extent mapping", "description": "EO mapping of the flood-affected area."}
     ],
     "assets": [
       {"name": "Handheld GPS", "kind": "instrument", "category": "Field"},
       {"name": "Field vehicle", "kind": "vehicle", "category": "Transport"}
     ],
     "quotes": [
       {"project": "Community water-point survey", "quote_number": "Q-0001", "total": 0, "currency_code": "USD", "notes": "Draft donor-facing quote."}
     ]}'::jsonb)
on conflict (id) do nothing;

comment on table public.workspace_templates is 'Workspace start templates: admin-managed presets applied once per workspace via apply_workspace_template().';

-- Applies a template to a workspace the caller belongs to. Idempotent: a
-- workspace can only apply a given template once (tracked on
-- workspace_onboarding.applied_template_id).
create or replace function public.apply_workspace_template(p_workspace_id uuid, p_template_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_template public.workspace_templates%rowtype;
  v_applied text;
  v_projects int := 0;
  v_assets int := 0;
  v_quotes int := 0;
  v_project_ids jsonb := '{}'::jsonb;
  v_pid uuid;
  p jsonb;
  a jsonb;
  q jsonb;
begin
  if v_user_id is null then
    raise exception 'Authentication required.';
  end if;

  if not public.is_workspace_member(p_workspace_id) then
    raise exception 'You can only apply a template to a workspace you belong to.';
  end if;

  select * into v_template
  from public.workspace_templates
  where id = p_template_id and active = true;
  if not found then
    raise exception 'Unknown or inactive workspace template.';
  end if;

  select applied_template_id into v_applied
  from public.workspace_onboarding
  where workspace_id = p_workspace_id;

  if v_applied is not null then
    return jsonb_build_object(
      'applied', false,
      'template_id', p_template_id,
      'already_applied', v_applied
    );
  end if;

  for p in select * from jsonb_array_elements(coalesce(v_template.payload -> 'projects', '[]'::jsonb)) loop
    insert into public.projects (workspace_id, name, description, status, created_by)
    values (
      p_workspace_id,
      p ->> 'name',
      nullif(p ->> 'description', ''),
      coalesce(nullif(p ->> 'status', ''), 'draft')::public.project_status,
      v_user_id
    )
    returning id into v_pid;
    v_project_ids := v_project_ids || jsonb_build_object(p ->> 'name', v_pid);
    v_projects := v_projects + 1;
  end loop;

  for a in select * from jsonb_array_elements(coalesce(v_template.payload -> 'assets', '[]'::jsonb)) loop
    insert into public.assets (workspace_id, name, kind, category, make, model, status, created_by)
    values (
      p_workspace_id,
      a ->> 'name',
      coalesce(nullif(a ->> 'kind', ''), 'instrument')::public.asset_kind,
      nullif(a ->> 'category', ''),
      nullif(a ->> 'make', ''),
      nullif(a ->> 'model', ''),
      'available'::public.asset_status,
      v_user_id
    );
    v_assets := v_assets + 1;
  end loop;

  for q in select * from jsonb_array_elements(coalesce(v_template.payload -> 'quotes', '[]'::jsonb)) loop
    insert into public.quotes (workspace_id, project_id, quote_number, status, currency_code, total, notes, created_by)
    values (
      p_workspace_id,
      (v_project_ids ->> (q ->> 'project'))::uuid,
      q ->> 'quote_number',
      'draft'::public.quote_status,
      coalesce(nullif(q ->> 'currency_code', ''), 'USD'),
      coalesce((q ->> 'total')::numeric, 0),
      nullif(q ->> 'notes', ''),
      v_user_id
    );
    v_quotes := v_quotes + 1;
  end loop;

  insert into public.workspace_onboarding (workspace_id, applied_template_id)
  values (p_workspace_id, p_template_id)
  on conflict (workspace_id)
  do update set applied_template_id = excluded.applied_template_id;

  return jsonb_build_object(
    'applied', true,
    'template_id', p_template_id,
    'projects', v_projects,
    'assets', v_assets,
    'quotes', v_quotes
  );
end;
$$;

grant execute on function public.apply_workspace_template(uuid, text) to authenticated;

comment on function public.apply_workspace_template(uuid, text) is 'Creates a template''s sample projects, assets and draft quote in a member workspace. Idempotent per workspace.';
