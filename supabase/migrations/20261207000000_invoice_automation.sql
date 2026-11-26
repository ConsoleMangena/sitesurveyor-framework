-- Invoice lifecycle automation: send/reminder bookkeeping on the invoice row.
--
-- sent_at records when a draft became sent; last_reminder_at and
-- reminder_count track payment reminders so the workspace can see "we already
-- nudged them twice" and the UI can offer one-click reminders for overdue
-- invoices. record_invoice_reminder increments atomically and is gated on the
-- same finance role as invoice updates.

alter table public.invoices
  add column if not exists sent_at timestamptz,
  add column if not exists last_reminder_at timestamptz,
  add column if not exists reminder_count integer not null default 0
    check (reminder_count >= 0);

comment on column public.invoices.sent_at is 'When the invoice was sent to the client.';
comment on column public.invoices.last_reminder_at is 'When the last payment reminder was recorded.';
comment on column public.invoices.reminder_count is 'How many payment reminders have been recorded.';

create or replace function public.record_invoice_reminder(p_invoice_id uuid)
returns public.invoices
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.invoices%rowtype;
begin
  select * into v_row from public.invoices where id = p_invoice_id;
  if not found then
    raise exception 'Invoice % does not exist', p_invoice_id;
  end if;

  if not public.can_manage_finance(v_row.workspace_id) then
    raise exception 'Only workspace owners, admins and finance can remind on invoices.';
  end if;

  update public.invoices
  set last_reminder_at = now(),
      reminder_count = reminder_count + 1,
      -- A reminded invoice that is past due stays overdue; one that is not yet
      -- due is simply "sent".
      status = case
        when status = 'overdue' then 'overdue'
        when status = 'sent' and due_date is not null and due_date < current_date then 'overdue'
        else status
      end
  where id = p_invoice_id
  returning * into v_row;

  return v_row;
end;
$$;

grant execute on function public.record_invoice_reminder(uuid) to authenticated;

comment on function public.record_invoice_reminder(uuid) is 'Records a payment reminder on an invoice (finance role) and marks it overdue when the due date has passed.';
