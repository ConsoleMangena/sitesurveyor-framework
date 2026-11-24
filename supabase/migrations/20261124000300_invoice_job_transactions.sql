-- Atomic invoice writes and scoped job deletion.
-- SECURITY DEFINER is required because an invoice consists of a parent and child rows,
-- and job deletion also covers legacy survey_runs.project_id links. Every function
-- authorizes the caller before writing and pins search_path to public.

create or replace function public.create_invoice_with_items(
  p_workspace_id uuid,
  p_invoice jsonb,
  p_items jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_invoice public.invoices;
  v_new_invoice public.invoices;
  v_new_item public.invoice_items;
  v_items public.invoice_items[];
  v_item jsonb;
  v_line_number integer := 0;
begin
  if v_user_id is null or not public.can_manage_finance(p_workspace_id) then
    raise exception 'Not authorised to create invoices in this workspace'
      using errcode = '42501';
  end if;
  if p_invoice is null or jsonb_typeof(p_invoice) <> 'object' then
    raise exception 'Invoice must be a JSON object' using errcode = '22023';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'Invoice items must be a JSON array' using errcode = '22023';
  end if;

  -- Ownership fields are never accepted from the browser. Defaults and constraints
  -- still apply, so malformed item data aborts the whole invoice insert.
  v_new_invoice := jsonb_populate_record(NULL::public.invoices,
    p_invoice || jsonb_build_object(
      'workspace_id', p_workspace_id,
      'created_by', v_user_id
    ));
  insert into public.invoices select (v_new_invoice).* returning * into v_invoice;

  if jsonb_array_length(p_items) > 0 then
    for v_item in select value from jsonb_array_elements(p_items)
    loop
      if jsonb_typeof(v_item) <> 'object' then
        raise exception 'Each invoice item must be a JSON object' using errcode = '22023';
      end if;
      v_line_number := v_line_number + 1;
      v_new_item := jsonb_populate_record(NULL::public.invoice_items,
        v_item || jsonb_build_object(
          'workspace_id', p_workspace_id,
          'invoice_id', v_invoice.id,
          'line_number', v_line_number
        ));
      v_items := array_append(v_items, v_new_item);
    end loop;

    insert into public.invoice_items select * from unnest(v_items);
  end if;

  return jsonb_build_object(
    'invoice', to_jsonb(v_invoice),
    'items', coalesce((
      select jsonb_agg(to_jsonb(i) order by i.line_number)
      from public.invoice_items i where i.invoice_id = v_invoice.id
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.replace_invoice_items(
  p_workspace_id uuid,
  p_invoice_id uuid,
  p_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_invoice_workspace_id uuid;
  v_new_item public.invoice_items;
  v_item jsonb;
  v_line_number integer := 0;
  v_items public.invoice_items[];
begin
  if v_user_id is null or not public.can_manage_finance(p_workspace_id) then
    raise exception 'Not authorised to manage invoice items in this workspace'
      using errcode = '42501';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'Invoice items must be a JSON array' using errcode = '22023';
  end if;

  select workspace_id into v_invoice_workspace_id
  from public.invoices where id = p_invoice_id;
  if not found then
    raise exception 'Invoice not found' using errcode = 'P0002';
  end if;
  if v_invoice_workspace_id <> p_workspace_id then
    raise exception 'Invoice does not belong to this workspace'
      using errcode = '42501';
  end if;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'Each invoice item must be a JSON object' using errcode = '22023';
    end if;
    v_line_number := v_line_number + 1;
    v_new_item := jsonb_populate_record(NULL::public.invoice_items,
      v_item || jsonb_build_object(
        'workspace_id', p_workspace_id,
        'invoice_id', p_invoice_id,
        'line_number', v_line_number
      ));
    v_items := array_append(v_items, v_new_item);
  end loop;

  delete from public.invoice_items
  where invoice_id = p_invoice_id and workspace_id = p_workspace_id;

  if jsonb_array_length(p_items) > 0 then
    insert into public.invoice_items select * from unnest(v_items);
  end if;

  return jsonb_build_object(
    'items', coalesce((
      select jsonb_agg(to_jsonb(i) order by i.line_number)
      from public.invoice_items i where i.invoice_id = p_invoice_id
    ), '[]'::jsonb)
  );
end;
$$;

-- Hard-delete the job and its database dependants atomically. The repository removes
-- storage objects first, so a storage failure leaves both the job and its records intact.
create or replace function public.delete_job_transaction(
  p_workspace_id uuid,
  p_job_id uuid,
  p_job_title text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_job_workspace_id uuid;
begin
  if v_user_id is null then
    raise exception 'You must be signed in to delete a job' using errcode = '42501';
  end if;

  select workspace_id into v_job_workspace_id
  from public.jobs where id = p_job_id for update;
  if not found then
    raise exception 'Job not found' using errcode = 'P0002';
  end if;
  if v_job_workspace_id <> p_workspace_id then
    raise exception 'Job does not belong to this workspace' using errcode = '42501';
  end if;
  if not (
    public.is_platform_admin()
    or public.is_workspace_member(p_workspace_id)
    or exists (
      select 1 from public.workspaces w
      where w.id = p_workspace_id and w.owner_user_id = v_user_id
    )
  ) then
    raise exception 'Not authorised to delete jobs in this workspace'
      using errcode = '42501';
  end if;

  -- Older surveys sometimes used project_id for the job identifier. Those rows do
  -- not have the newer job_id FK, so remove them explicitly before the job cascade.
  delete from public.survey_runs
  where workspace_id = p_workspace_id
    and (
      job_id = p_job_id
      or project_id = p_job_id
      or (p_job_title is not null and trim(p_job_title) <> '' and client_name = trim(p_job_title))
    );
  delete from public.jobs where id = p_job_id and workspace_id = p_workspace_id;
end;
$$;

revoke all on function public.create_invoice_with_items(uuid, jsonb, jsonb) from public, anon;
revoke all on function public.replace_invoice_items(uuid, uuid, jsonb) from public, anon;
revoke all on function public.delete_job_transaction(uuid, uuid, text) from public, anon;
grant execute on function public.create_invoice_with_items(uuid, jsonb, jsonb) to authenticated;
grant execute on function public.replace_invoice_items(uuid, uuid, jsonb) to authenticated;
grant execute on function public.delete_job_transaction(uuid, uuid, text) to authenticated;
