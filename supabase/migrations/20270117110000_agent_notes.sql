-- S-15 phase 4: the owner's AI tools (kairos-mcp) and the in-app chat read and edit notes (FR-013,
-- FR-008). public.apply_agent_changes accepts `notes` on create and update; the change is logged
-- in ai_changes with before/after like every other field (undoable from AI activity, which
-- restores the old text as an owner edit); the text an AI tool replaces is kept in
-- task_note_versions with source 'ai'. Attachments stay out of the write path: tools see their
-- names, types and sizes only (kairos-mcp), never their contents or links.
-- Redefined from 20270113090000_agent_access.sql (sync.agent_log_diff and
-- public.apply_agent_changes): only `notes` is added. Not destructive.

create or replace function sync.agent_log_diff(
  p_owner uuid, p_task uuid, p_before jsonb, p_after jsonb, p_batch uuid, p_client text, p_name text)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  tracked constant text[] := array[
    'title', 'due_date', 'due_time', 'important', 'urgent', 'start_date', 'start_time', 'duration_minutes',
    'list_id', 'tag_ids', 'parent_id', 'checklist', 'keywords', 'board_status', 'reminders',
    'repeat_rule', 'repeat_from', 'waiting_for', 'follow_up_on', 'project_id', 'completed_at', 'deleted_at',
    'notes'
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

create or replace function public.apply_agent_changes(p_owner uuid, p_client_id text, p_client_name text, p_changes jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  agent_fields constant text[] := array[
    'title', 'due_date', 'due_time', 'important', 'urgent', 'start_date', 'start_time', 'duration_minutes',
    'list_id', 'tag_ids', 'parent_id', 'checklist', 'keywords', 'board_status', 'reminders',
    'repeat_rule', 'repeat_from', 'waiting_for', 'follow_up_on', 'project_id',
    'notes'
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
      -- S-15: the text an AI tool replaces is kept as an 'ai' version (the 'replaced' one the
      -- merge would add is then the same text, so it is skipped).
      if v_fields ? 'notes' and sync.note_text(v_fields -> 'notes') is distinct from v_before ->> 'notes' then
        perform sync.save_note_version(v_task, v_before ->> 'notes', 'ai');
      end if;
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
