-- Team chat: @mentions, /commands and real replies.
--
-- The room already had editing, deleting and typing indicators, but a message
-- was flat text: no way to call someone in, no way to say what kind of message
-- it was, and the reply button only drew a banner on the message being quoted
-- because nothing about the reply was ever stored.
--
-- Three columns carry the meaning now:
--   mentions     the members the author called in, so the bell can be precise
--                instead of alerting the whole workspace for every line;
--   kind         text | me | shout | code, the /command the author used;
--   reply_to_id  the message being answered, so a thread survives the session.
--
-- The mention notification is written here rather than in the browser: a
-- message can also be posted by the API, an integration or a future mobile
-- client, and a mention must reach the person either way.

alter table public.chat_messages
  add column if not exists mentions uuid[] not null default '{}'::uuid[],
  add column if not exists kind text not null default 'text',
  add column if not exists reply_to_id uuid references public.chat_messages(id) on delete set null;

do $$
begin
  alter table public.chat_messages
    add constraint chat_messages_kind_check check (kind in ('text', 'me', 'shout', 'code'));
exception when duplicate_object then
  null;
end $$;

create index if not exists idx_chat_messages_mentions
  on public.chat_messages using gin (mentions);

-- The room is meant to push: the client subscribes to postgres_changes on this
-- table, but the publication carried no tables at all, so messages only arrived
-- on the next poll.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'chat_messages'
     ) then
    alter publication supabase_realtime add table public.chat_messages;
  end if;
end $$;

/**
 * Notify the members a message named.
 *
 * Only people actually mentioned hear about it, the author is never one of them
 * (notify_activity drops the actor), and a mention of somebody who is not in the
 * workspace notifies nobody. Chat is high volume, so nothing is written to the
 * audit log here — the message row is its own record.
 */
create or replace function public.notify_chat_mentions()
returns trigger
language plpgsql
security definer
set search_path = public, audit, pg_temp
as $$
declare
  v_sender text;
  v_preview text;
  v_recipients uuid[];
begin
  if new.mentions is null or cardinality(new.mentions) = 0 then
    return new;
  end if;

  select coalesce(nullif(btrim(coalesce(p.full_name, '')), ''), p.email, 'A teammate')
    into v_sender
    from public.profiles p
   where p.id = new.user_id;
  v_sender := coalesce(v_sender, 'A teammate');

  v_preview := left(regexp_replace(coalesce(new.content, ''), '\s+', ' ', 'g'), 160);

  select coalesce(array_agg(wm.user_id), '{}'::uuid[])
    into v_recipients
    from public.workspace_members wm
   where wm.workspace_id = new.workspace_id
     and wm.status in ('active', 'invited')
     and wm.user_id = any (new.mentions);

  if v_recipients is null or cardinality(v_recipients) = 0 then
    return new;
  end if;

  perform public.notify_activity_safe(
    new.workspace_id,
    'chat_mention',
    format('%s mentioned you', v_sender),
    v_preview,
    jsonb_build_object('view', 'teamChat', 'message_id', new.id, 'sender_id', new.user_id),
    'chat_messages',
    new.id,
    v_recipients,
    null,
    false
  );

  return new;
end;
$$;

drop trigger if exists notify_chat_mentions on public.chat_messages;
create trigger notify_chat_mentions
  after insert on public.chat_messages
  for each row execute function public.notify_chat_mentions();
