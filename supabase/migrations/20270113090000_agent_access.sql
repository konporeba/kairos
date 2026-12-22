-- S-18 phase 1: the owner's AI tools (FR-008). Not destructive: two columns, a table, policies
-- and functions.
--
-- * ai_changes.client_id / client_name: the OAuth client (the tool) that made an agent change;
--   null for the app's own AI. Agent rows have model 'agent'; one batch_id per tool call.
-- * agent_clients: when each tool last called (Account → Connected AI tools). Server-written.
-- * public.apply_agent_changes: the only way a tool changes data (service role, called by the
--   kairos-mcp edge function). An agent acts as the owner (owner decision 2026-12-22): its edits
--   are owner-sourced, so they may change what the owner set by hand, and every field that
--   changed is logged with before/after so it can be undone. At most 50 tasks per call.
-- * Token guard: an OAuth token carries a client_id claim. Such a token must never reach data
--   any other way, or a tool could change tasks with no log row:
--   - PostgREST (every table, view and RPC, security definer ones included) refuses it in a
--     pre-request check (sync.check_request);
--   - Realtime and Storage, which do not go through PostgREST, are covered by a restrictive
--     "no tool tokens" policy on every table in public and on storage.objects.
--   supabase/tests/tool_token_guard.test.sql fails when a new public table lacks the policy.

-- --- Who made an agent change ---------------------------------------------------------------

alter table public.ai_changes
  add column client_id text,
  add column client_name text;
comment on column public.ai_changes.client_id is 'The OAuth client (AI tool) that made this change (S-18); null for the app''s own AI.';
comment on column public.ai_changes.client_name is 'The tool''s name as it registered, for the AI activity list (S-18).';

create index ai_changes_batch_id_idx on public.ai_changes (batch_id) where batch_id is not null;

create table public.agent_clients (
  owner_id uuid not null references auth.users (id) on delete cascade,
  client_id text not null check (length(client_id) between 1 and 200),
  client_name text not null check (length(client_name) between 1 and 200),
  last_used_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  primary key (owner_id, client_id)
);
comment on table public.agent_clients is 'When each of the owner''s AI tools last called kairos-mcp (S-18). Server-written.';

alter table public.agent_clients enable row level security;
create policy "owner can read own agent clients" on public.agent_clients for select to authenticated
  using (owner_id = (select auth.uid()));
revoke all on public.agent_clients from anon, authenticated;
grant select on public.agent_clients to authenticated;

-- --- Token guard ----------------------------------------------------------------------------

-- Whether this request carries an OAuth token issued to an AI tool (its client_id claim).
create function sync.is_tool_token()
returns boolean
language sql
stable
set search_path = ''
as $$
  select nullif(auth.jwt() ->> 'client_id', '') is not null
$$;

revoke execute on function sync.is_tool_token() from public;
-- PostgREST runs the pre-request check below as the request's role, so every role it serves
-- (anon, authenticated, and service_role for the edge functions) needs to reach it.
grant usage on schema sync to anon, service_role;
grant execute on function sync.is_tool_token() to anon, authenticated, service_role;

-- PostgREST runs this before every request: a tool token may only use kairos-mcp.
create function sync.check_request()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if sync.is_tool_token() then
    raise exception 'AI tools reach Kairos only through kairos-mcp'
      using errcode = '42501', hint = 'Use the Kairos MCP server.';
  end if;
end;
$$;

revoke execute on function sync.check_request() from public;
grant execute on function sync.check_request() to anon, authenticated, service_role;

alter role authenticator set pgrst.db_pre_request = 'sync.check_request';
notify pgrst, 'reload config';

-- Restrictive: combined with AND on top of each table's own policies.
do $$
declare
  t record;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format(
      'create policy "no tool tokens" on public.%I as restrictive for all to authenticated
         using (not (select sync.is_tool_token())) with check (not (select sync.is_tool_token()))',
      t.tablename);
  end loop;
end;
$$;

create policy "no tool tokens" on storage.objects as restrictive for all to authenticated
  using (not (select sync.is_tool_token())) with check (not (select sync.is_tool_token()));

-- --- Agent writes ----------------------------------------------------------------------------

-- Fails unless every list, tag, project and parent a tool names is the owner's own and live:
-- the write path runs as security definer, so row-level security does not check them.
create function sync.agent_check_refs(p_owner uuid, p_task uuid, p_fields jsonb)
returns void
language plpgsql
stable
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_fields ->> 'list_id' is not null then
    v_id := sync.uuid_or_null(p_fields ->> 'list_id');
    if v_id is null or not exists (
      select 1 from public.lists l where l.id = v_id and l.owner_id = p_owner and l.deleted_at is null) then
      raise exception 'unknown list: %', p_fields ->> 'list_id' using errcode = '22023';
    end if;
  end if;
  if p_fields ? 'tag_ids' then
    if jsonb_typeof(p_fields -> 'tag_ids') <> 'array' then
      raise exception 'tag_ids must be an array' using errcode = '22023';
    end if;
    if exists (
      select 1 from jsonb_array_elements_text(p_fields -> 'tag_ids') e(v)
      where sync.uuid_or_null(e.v) is null
         or not exists (select 1 from public.tags g
                        where g.id = sync.uuid_or_null(e.v) and g.owner_id = p_owner and g.deleted_at is null)) then
      raise exception 'unknown tag in tag_ids' using errcode = '22023';
    end if;
  end if;
  if p_fields ->> 'project_id' is not null then
    v_id := sync.uuid_or_null(p_fields ->> 'project_id');
    if v_id is null or not exists (
      select 1 from public.projects p where p.id = v_id and p.owner_id = p_owner and p.deleted_at is null) then
      raise exception 'unknown project: %', p_fields ->> 'project_id' using errcode = '22023';
    end if;
  end if;
  if p_fields ->> 'parent_id' is not null then
    v_id := sync.uuid_or_null(p_fields ->> 'parent_id');
    if v_id is null or v_id = p_task or not exists (
      select 1 from public.tasks t where t.id = v_id and t.owner_id = p_owner and t.deleted_at is null) then
      raise exception 'unknown parent task: %', p_fields ->> 'parent_id' using errcode = '22023';
    end if;
    -- Subtasks are one level deep: a loop or a grandchild would hide tasks from every view.
    if exists (
      select 1 from public.tasks t join public.tasks p on p.id = t.parent_id and p.deleted_at is null
      where t.id = v_id) then
      raise exception 'a subtask cannot have subtasks: % is itself a subtask', p_fields ->> 'parent_id' using errcode = '22023';
    end if;
    if exists (
      select 1 from public.tasks c where c.parent_id = p_task and c.owner_id = p_owner and c.deleted_at is null) then
      raise exception 'a task with subtasks cannot become a subtask; move its subtasks first' using errcode = '22023';
    end if;
  end if;
end;
$$;

revoke execute on function sync.agent_check_refs(uuid, uuid, jsonb) from public, anon, authenticated;

-- A stamp after every edit the task already has (a device clock may run ahead of the server's),
-- so the agent's edit is never ignored as older.
create function sync.agent_stamp(p_task uuid)
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select greatest(clock_timestamp(), coalesce(max(s.value::timestamptz), clock_timestamp()) + interval '1 millisecond')
  from public.tasks t, jsonb_each_text(t.field_edited_at) as s
  where t.id = p_task
$$;

revoke execute on function sync.agent_stamp(uuid) from public, anon, authenticated;

-- Logs every tracked task field whose value changed between two snapshots of one task.
create function sync.agent_log_diff(
  p_owner uuid, p_task uuid, p_before jsonb, p_after jsonb, p_batch uuid, p_client text, p_name text)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  tracked constant text[] := array[
    'title', 'due_date', 'due_time', 'important', 'urgent', 'start_date', 'start_time', 'duration_minutes',
    'list_id', 'tag_ids', 'parent_id', 'checklist', 'keywords', 'board_status', 'reminders',
    'repeat_rule', 'repeat_from', 'waiting_for', 'follow_up_on', 'project_id', 'completed_at', 'deleted_at'
  ];
  v_field text;
  v_count integer := 0;
begin
  foreach v_field in array tracked loop
    if p_before -> v_field is distinct from p_after -> v_field then
      insert into public.ai_changes (owner_id, row_id, field, before, after, model, kind, batch_id, client_id, client_name)
      values (p_owner, p_task, v_field, p_before -> v_field, p_after -> v_field, 'agent', 'applied', p_batch, p_client, p_name);
      v_count := v_count + 1;
    end if;
  end loop;
  return v_count;
end;
$$;

revoke execute on function sync.agent_log_diff(uuid, uuid, jsonb, jsonb, uuid, text, text) from public, anon, authenticated;

-- Applies one tool call's task changes as the owner and logs them, in one transaction.
-- p_changes: [{op, task_id, fields?, repeat_copy?}]
--   create   — task_id (new uuid), fields (title required; raw_input defaults to the title).
--              Saved before any AI step; the AI sort fills the fields left empty.
--   update   — task_id, fields (AGENT_FIELDS below).
--   complete — task_id; repeat_copy {task_id, fields, ai_fields} when it repeats (built by
--              kairos-mcp from recurrence.ts, as the device builds it). A running timer on the
--              task stops at the completion (capped at 4 hours, as on the device).
--   delete   — task_id; its live subtasks are deleted with it.
-- At most 50 distinct tasks per call; any error rolls the whole call back. Returns
-- {batch_id, tasks: [changed rows], changes: n, skipped: [{task_id, op, reason}]}.
create function public.apply_agent_changes(p_owner uuid, p_client_id text, p_client_name text, p_changes jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  agent_fields constant text[] := array[
    'title', 'due_date', 'due_time', 'important', 'urgent', 'start_date', 'start_time', 'duration_minutes',
    'list_id', 'tag_ids', 'parent_id', 'checklist', 'keywords', 'board_status', 'reminders',
    'repeat_rule', 'repeat_from', 'waiting_for', 'follow_up_on', 'project_id'
  ];
  max_tasks constant integer := 50;
  v_batch uuid := gen_random_uuid();
  -- No name (the lookup failed): keep the name this tool was stored under.
  v_name text := left(coalesce(nullif(btrim(p_client_name), ''),
    (select c.client_name from public.agent_clients c where c.owner_id = p_owner and c.client_id = p_client_id), 'AI tool'), 200);
  v_change jsonb;
  v_op text;
  v_task uuid;
  v_fields jsonb;
  v_key text;
  v_before jsonb;
  v_after jsonb;
  v_at timestamptz;
  -- The recorded time (completed_at, a timer's end, deleted_at): the server's clock. v_at is only the
  -- merge stamp, which follows the latest device stamp even when a device clock ran ahead.
  v_now timestamptz;
  v_copy jsonb;
  v_copy_id uuid;
  v_sub record;
  v_changed uuid[] := '{}';
  v_skipped jsonb := '[]';
begin
  if p_owner is null or coalesce(btrim(p_client_id), '') = '' then
    raise exception 'an agent change needs an owner and a client id' using errcode = '22023';
  end if;
  if p_changes is null or jsonb_typeof(p_changes) <> 'array' or jsonb_array_length(p_changes) = 0 then
    raise exception 'changes must be a non-empty JSON array' using errcode = '22023';
  end if;
  if (select count(distinct c ->> 'task_id') from jsonb_array_elements(p_changes) c) > max_tasks then
    raise exception 'at most % tasks per call', max_tasks using errcode = '22023';
  end if;

  -- sync.apply_task_change creates rows for auth.uid(): act as the owner for this transaction.
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', p_owner, 'role', 'authenticated')::text, true);

  for v_change in select value from jsonb_array_elements(p_changes) loop
    v_op := v_change ->> 'op';
    v_task := sync.uuid_or_null(v_change ->> 'task_id');
    v_fields := coalesce(v_change -> 'fields', '{}');
    if v_task is null then
      raise exception 'each change needs a task_id (uuid)' using errcode = '22023';
    end if;
    if jsonb_typeof(v_fields) <> 'object' then
      raise exception 'fields must be an object' using errcode = '22023';
    end if;

    if v_op = 'create' then
      if exists (select 1 from public.tasks t where t.id = v_task) then
        raise exception 'task % already exists', v_task using errcode = '22023';
      end if;
      for v_key in select jsonb_object_keys(v_fields) loop
        if not (v_key = any (agent_fields) or v_key = 'raw_input') then
          raise exception 'an AI tool may not set field: %', v_key using errcode = '22023';
        end if;
      end loop;
      if coalesce(btrim(v_fields ->> 'title'), '') = '' then
        raise exception 'a new task needs a title' using errcode = '22023';
      end if;
      perform sync.agent_check_refs(p_owner, v_task, v_fields);
      v_at := clock_timestamp();
      v_fields := v_fields
        || jsonb_build_object('title', left(btrim(v_fields ->> 'title'), 500),
                              'raw_input', coalesce(nullif(btrim(v_fields ->> 'raw_input'), ''), btrim(v_fields ->> 'title')),
                              'captured_at', v_at);
      perform sync.apply_task_change(jsonb_build_object(
        'row_id', v_task, 'edited_at', v_at, 'source', 'owner', 'fields', v_fields));
      select to_jsonb(t) into v_after from public.tasks t where t.id = v_task;
      insert into public.ai_changes (owner_id, row_id, field, before, after, model, kind, batch_id, client_id, client_name)
      values (p_owner, v_task, 'created', null,
              jsonb_build_object('title', v_after ->> 'title', 'due_date', v_after -> 'due_date', 'waiting_for', v_after -> 'waiting_for'),
              'agent', 'applied', v_batch, p_client_id, v_name);
      v_changed := v_changed || v_task;
      continue;
    end if;

    select to_jsonb(t) into v_before from public.tasks t
    where t.id = v_task and t.owner_id = p_owner and t.deleted_at is null
    for update;
    if not found and v_op = 'delete' and v_task = any (v_changed) then
      -- Already deleted with its parent earlier in this call.
      v_skipped := v_skipped || jsonb_build_object('task_id', v_task, 'op', v_op, 'reason', 'deleted with its parent');
      continue;
    elsif not found then
      raise exception 'no such task: %', v_task using errcode = 'P0002';
    end if;

    if v_op = 'update' then
      if v_fields = '{}' then
        raise exception 'an update needs fields' using errcode = '22023';
      end if;
      for v_key in select jsonb_object_keys(v_fields) loop
        if not v_key = any (agent_fields) then
          raise exception 'an AI tool may not set field: %', v_key using errcode = '22023';
        end if;
      end loop;
      if v_fields ? 'title' and coalesce(btrim(v_fields ->> 'title'), '') = '' then
        raise exception 'a title cannot be empty' using errcode = '22023';
      end if;
      perform sync.agent_check_refs(p_owner, v_task, v_fields);
      perform sync.apply_task_change(jsonb_build_object(
        'row_id', v_task, 'edited_at', sync.agent_stamp(v_task), 'source', 'owner', 'fields', v_fields));

    elsif v_op = 'complete' then
      if v_before ->> 'completed_at' is not null then
        v_skipped := v_skipped || jsonb_build_object('task_id', v_task, 'op', v_op, 'reason', 'already completed');
        continue;
      end if;
      v_at := sync.agent_stamp(v_task);
      v_now := clock_timestamp();
      perform sync.apply_task_change(jsonb_build_object(
        'row_id', v_task, 'edited_at', v_at, 'source', 'owner', 'fields', jsonb_build_object('completed_at', v_now)));

      -- A running timer stops with the completion, capped at 4 hours (src/lib/time-entries.ts).
      update public.time_entries e set
        ended_at = least(v_now, e.started_at + interval '240 minutes'),
        field_edited_at = e.field_edited_at || jsonb_build_object('ended_at', v_at),
        field_source = e.field_source || jsonb_build_object('ended_at', 'owner')
      where e.task_id = v_task and e.owner_id = p_owner and e.kind = 'timer' and e.ended_at is null;

      v_copy := v_change -> 'repeat_copy';
      if v_copy is not null and jsonb_typeof(v_copy) = 'object' then
        v_copy_id := sync.uuid_or_null(v_copy ->> 'task_id');
        if v_copy_id is null or jsonb_typeof(v_copy -> 'fields') is distinct from 'object' then
          raise exception 'repeat_copy needs task_id and fields' using errcode = '22023';
        end if;
        perform sync.apply_task_change(jsonb_build_object(
          'row_id', v_copy_id, 'edited_at', v_at, 'source', 'owner',
          'fields', (v_copy -> 'fields') || jsonb_build_object('repeat_of', v_task, 'captured_at', v_now)));
        if exists (select 1 from public.tasks t where t.id = v_copy_id) then
          -- The AI's half of the copy (its list, tags, priority stay the AI's), as the device sends it.
          if jsonb_typeof(v_copy -> 'ai_fields') = 'object' and v_copy -> 'ai_fields' <> '{}' then
            perform sync.apply_task_change(jsonb_build_object(
              'row_id', v_copy_id, 'edited_at', v_at, 'source', 'ai', 'fields', v_copy -> 'ai_fields'));
          end if;
          insert into public.ai_changes (owner_id, row_id, field, before, after, model, kind, batch_id, client_id, client_name)
          select p_owner, t.id, 'created', null,
                 jsonb_build_object('title', t.title, 'due_date', t.due_date, 'waiting_for', t.waiting_for),
                 'agent', 'applied', v_batch, p_client_id, v_name
          from public.tasks t where t.id = v_copy_id;
          v_changed := v_changed || v_copy_id;
        else
          v_skipped := v_skipped || jsonb_build_object('task_id', v_task, 'op', v_op, 'reason', 'next copy already exists');
        end if;
      end if;

    elsif v_op = 'delete' then
      v_at := sync.agent_stamp(v_task);
      v_now := clock_timestamp();
      for v_sub in
        select t.id, to_jsonb(t) as row from public.tasks t
        where t.parent_id = v_task and t.owner_id = p_owner and t.deleted_at is null
        for update
      loop
        perform sync.apply_task_change(jsonb_build_object(
          'row_id', v_sub.id, 'edited_at', greatest(v_at, sync.agent_stamp(v_sub.id)), 'source', 'owner',
          'fields', jsonb_build_object('deleted_at', v_now)));
        perform sync.agent_log_diff(p_owner, v_sub.id, v_sub.row,
          (select to_jsonb(t) from public.tasks t where t.id = v_sub.id), v_batch, p_client_id, v_name);
        v_changed := v_changed || v_sub.id;
      end loop;
      perform sync.apply_task_change(jsonb_build_object(
        'row_id', v_task, 'edited_at', v_at, 'source', 'owner', 'fields', jsonb_build_object('deleted_at', v_now)));

    else
      raise exception 'unknown op: %', coalesce(v_op, '(none)') using errcode = '22023';
    end if;

    select to_jsonb(t) into v_after from public.tasks t where t.id = v_task;
    if sync.agent_log_diff(p_owner, v_task, v_before, v_after, v_batch, p_client_id, v_name) > 0 then
      v_changed := v_changed || v_task;
    else
      v_skipped := v_skipped || jsonb_build_object('task_id', v_task, 'op', v_op, 'reason', 'nothing changed');
    end if;
  end loop;

  insert into public.agent_clients (owner_id, client_id, client_name, last_used_at)
  values (p_owner, p_client_id, v_name, now())
  on conflict (owner_id, client_id) do update set client_name = excluded.client_name, last_used_at = excluded.last_used_at;

  return jsonb_build_object(
    'batch_id', v_batch,
    'tasks', coalesce((select jsonb_agg(to_jsonb(t) order by t.id) from public.tasks t
                       where t.id = any (v_changed) and t.owner_id = p_owner), '[]'),
    'changes', (select count(*) from public.ai_changes a where a.batch_id = v_batch),
    'skipped', v_skipped);
end;
$$;

comment on function public.apply_agent_changes(uuid, text, text, jsonb) is
  'Server only (kairos-mcp, service role): applies one AI tool call as the owner and logs it. See migration 20270113090000.';

revoke execute on function public.apply_agent_changes(uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.apply_agent_changes(uuid, text, text, jsonb) to service_role;
