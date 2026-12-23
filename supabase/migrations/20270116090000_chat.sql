-- S-17 phase 1: chat with tasks (FR-010, FR-038). Not destructive: two tables, a trigger and
-- functions.
--
-- * public.chat_messages: one conversation per owner and task (task_id null = the general
--   chat). The owner reads their messages (not synced; the chat screen reads them when it
--   opens); every write comes from the task-chat edge function through the service role.
--   - choices: [{label, task_ids[]}] when the reply asks "which one?" (ask_owner);
--     picked_task_ids: the owner's tap on one of them, saved on the owner's next message.
--   - proposal: {steps: [{tool, args}], task_count, summary} when the reply holds back a delete
--     or a change to more than 5 tasks until the owner's Confirm; proposal_status follows it.
--   - batch_ids: the ai_changes batches the reply applied (Undo on the reply).
--   Retention: 7 days (pruned by chat_begin_message) and the 50 newest per conversation (the
--   chat_messages_keep_50 trigger). A hard-deleted task takes its conversation with it.
-- * public.chat_usage: owner messages per owner and local day, for the cap of 100. A counter
--   rather than a count of messages, because retention and "New chat" delete messages.
-- * public.chat_begin_message: task-chat's call before it saves an owner message (service role
--   only): checks the task, counts the message, prunes old messages.
-- * public.chat_clear: the owner's "New chat".
-- Both tables carry the restrictive "no tool tokens" policy (migration 20270113090000): an AI
-- tool reaches Kairos only through kairos-mcp.

-- --- Messages ----------------------------------------------------------------------------------

create table public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  task_id uuid references public.tasks (id) on delete cascade,
  role text not null check (role in ('owner', 'assistant')),
  body text not null check (char_length(body) between 1 and 8000),
  status text not null default 'done' check (status in ('done', 'failed')),
  choices jsonb check (choices is null or jsonb_typeof(choices) = 'array'),
  proposal jsonb check (proposal is null or jsonb_typeof(proposal) = 'object'),
  proposal_status text check (proposal_status in ('pending', 'confirmed', 'cancelled', 'failed')),
  batch_ids uuid[] not null default '{}',
  picked_task_ids uuid[],
  created_at timestamptz not null default now(),
  check ((proposal is null) = (proposal_status is null))
);
comment on table public.chat_messages is 'S-17: chat conversations (task_id null = the general chat), kept 7 days and 50 messages each. Written only by the task-chat function.';
comment on column public.chat_messages.batch_ids is 'The ai_changes batches this reply applied, for Undo on the reply.';
comment on column public.chat_messages.picked_task_ids is 'The tasks of the choice the owner tapped, sent with this owner message.';

create index chat_messages_conversation_idx on public.chat_messages (owner_id, task_id, created_at desc);

alter table public.chat_messages enable row level security;

create policy "owner can read own chat messages"
  on public.chat_messages for select
  to authenticated
  using (owner_id = (select auth.uid()));

create policy "no tool tokens" on public.chat_messages as restrictive for all to authenticated
  using (not (select sync.is_tool_token())) with check (not (select sync.is_tool_token()));

revoke insert, update, delete, truncate on public.chat_messages from anon, authenticated;
revoke all on public.chat_messages from anon;

-- Keeps the 50 newest messages of the conversation a message was added to.
create function public.chat_messages_keep_50()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.chat_messages m
  where m.owner_id = new.owner_id
    and m.task_id is not distinct from new.task_id
    and m.id in (
      select k.id from public.chat_messages k
      where k.owner_id = new.owner_id and k.task_id is not distinct from new.task_id
      order by k.created_at desc, k.id desc
      offset 50);
  return null;
end;
$$;

revoke execute on function public.chat_messages_keep_50() from public, anon, authenticated, service_role;

create trigger chat_messages_keep_50
  after insert on public.chat_messages
  for each row execute function public.chat_messages_keep_50();

-- --- The daily cap -----------------------------------------------------------------------------

create table public.chat_usage (
  owner_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  messages integer not null default 0 check (messages >= 0),
  primary key (owner_id, day)
);
comment on table public.chat_usage is 'S-17: owner chat messages per owner and local day (the cap is 100). Written only by chat_begin_message.';

alter table public.chat_usage enable row level security;

create policy "owner can read own chat usage"
  on public.chat_usage for select
  to authenticated
  using (owner_id = (select auth.uid()));

create policy "no tool tokens" on public.chat_usage as restrictive for all to authenticated
  using (not (select sync.is_tool_token())) with check (not (select sync.is_tool_token()));

revoke insert, update, delete, truncate on public.chat_usage from anon, authenticated;
revoke all on public.chat_usage from anon;

-- --- The server's call -------------------------------------------------------------------------

-- Before task-chat saves an owner message: the task (when given) must be the owner's live task;
-- the message is counted on the owner's local day, at most 100 a day (raising rolls the count
-- back, so a refused message is not counted); messages older than 7 days are deleted.
create function public.chat_begin_message(p_owner uuid, p_task uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date;
  v_count integer;
begin
  if p_owner is null then
    raise exception 'owner required' using errcode = '22023';
  end if;
  if p_task is not null and not exists (
    select 1 from public.tasks t where t.id = p_task and t.owner_id = p_owner and t.deleted_at is null
  ) then
    raise exception 'no such task' using errcode = 'P0002';
  end if;

  v_today := sync.owner_today(p_owner);
  -- A week of counters is plenty; older days are never read.
  delete from public.chat_usage u where u.owner_id = p_owner and u.day < v_today - 7;
  insert into public.chat_usage as u (owner_id, day, messages) values (p_owner, v_today, 1)
  on conflict (owner_id, day) do update set messages = u.messages + 1
  returning u.messages into v_count;
  if v_count > 100 then
    raise exception 'Today''s 100 chat messages are used up. Chat again tomorrow.' using errcode = '54000';
  end if;

  delete from public.chat_messages m where m.owner_id = p_owner and m.created_at < now() - interval '7 days';
end;
$$;
comment on function public.chat_begin_message(uuid, uuid) is
  'Server only (task-chat, service role): checks the task, counts an owner chat message (cap 100 a day) and prunes week-old messages.';

revoke execute on function public.chat_begin_message(uuid, uuid) from public, anon, authenticated;
grant execute on function public.chat_begin_message(uuid, uuid) to service_role;

-- --- The owner's call --------------------------------------------------------------------------

-- "New chat": deletes one of the owner's conversations (p_task null = the general chat).
create function public.chat_clear(p_task uuid default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := auth.uid();
begin
  if v_owner is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  delete from public.chat_messages m where m.owner_id = v_owner and m.task_id is not distinct from p_task;
end;
$$;
comment on function public.chat_clear(uuid) is 'S-17: "New chat": deletes the owner''s conversation for a task (null = the general chat).';

revoke execute on function public.chat_clear(uuid) from public, anon;
grant execute on function public.chat_clear(uuid) to authenticated;
