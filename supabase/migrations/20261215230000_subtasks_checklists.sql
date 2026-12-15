-- S-02 phase 5: one level of subtasks (tasks.parent_id) and a checklist on each task.
--
-- A subtask is a full task with a parent. No foreign key on parent_id: the parent may arrive
-- later, and a subtask whose parent is unknown or deleted shows as a top-level task on the
-- device. The checklist is one field (an array of {id, text, done}): later edit wins for the
-- whole list.

alter table public.tasks add column parent_id uuid;
alter table public.tasks add column checklist jsonb not null default '[]';
comment on column public.tasks.parent_id is 'Parent task (one level); null, unknown or deleted = top-level. No FK: see migration notes.';
comment on column public.tasks.checklist is 'Array of {id, text, done}, merged as one field.';

-- A checklist value as stored: an array, or the empty array for anything else.
create function sync.checklist(value jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case when jsonb_typeof(value) = 'array' then value else '[]'::jsonb end
$$;

revoke execute on function sync.checklist(jsonb) from public, anon, service_role;
grant execute on function sync.checklist(jsonb) to authenticated;

-- Tasks: parent_id and checklist join the merge (same function as phase 4 plus these two).
-- A task naming itself as parent has none; a checklist that is not an array is empty. Both are
-- normalised, never refused (a refused change would block the device's outbox).
create or replace function sync.apply_task_change(change jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  allowed constant text[] := array[
    'title', 'raw_input', 'due_date', 'due_time', 'priority', 'important', 'urgent',
    'start_date', 'start_time', 'duration_minutes', 'list_id', 'tag_ids', 'parent_id', 'checklist', 'completed_at', 'deleted_at', 'captured_at'
  ];
  v_id uuid := (change ->> 'row_id')::uuid;
  v_edited_at timestamptz := (change ->> 'edited_at')::timestamptz;
  v_source text := coalesce(change ->> 'source', 'owner');
  v_fields jsonb := change -> 'fields';
  v_stamps jsonb;
  v_sources jsonb;
  v_apply jsonb := '{}';
  v_key text;
begin
  if v_id is null or v_edited_at is null or v_fields is null or jsonb_typeof(v_fields) <> 'object' then
    raise exception 'each change needs row_id, edited_at and a fields object' using errcode = '22023';
  end if;
  if v_source not in ('owner', 'ai') then
    raise exception 'unknown change source: %', v_source using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_fields) loop
    if not v_key = any (allowed) then
      raise exception 'unknown task field: %', v_key using errcode = '22023';
    end if;
  end loop;

  select t.field_edited_at, t.field_source into v_stamps, v_sources
  from public.tasks t
  where t.id = v_id
  for update;

  if not found then
    if not (v_fields ? 'title' and v_fields ? 'raw_input' and v_fields ? 'captured_at') then
      raise exception 'a new task needs title, raw_input and captured_at' using errcode = '22023';
    end if;
    v_fields := sync.task_priority_fields(v_fields, true);

    insert into public.tasks (
      id, owner_id, title, raw_input, due_date, due_time, priority, important, urgent,
      start_date, start_time, duration_minutes, list_id, tag_ids, parent_id, checklist,
      completed_at, deleted_at, captured_at, field_edited_at, field_source
    ) values (
      v_id,
      auth.uid(),
      v_fields ->> 'title',
      v_fields ->> 'raw_input',
      (v_fields ->> 'due_date')::date,
      case when v_fields ->> 'due_date' is null then null else (v_fields ->> 'due_time')::time end,
      coalesce((v_fields ->> 'priority')::smallint, 0),
      (v_fields ->> 'important')::boolean,
      (v_fields ->> 'urgent')::boolean,
      (v_fields ->> 'start_date')::date,
      case when v_fields ->> 'start_date' is null then null else (v_fields ->> 'start_time')::time end,
      case when (v_fields ->> 'duration_minutes')::integer > 0 then (v_fields ->> 'duration_minutes')::integer end,
      (v_fields ->> 'list_id')::uuid,
      sync.uuid_set(v_fields -> 'tag_ids'),
      nullif((v_fields ->> 'parent_id')::uuid, v_id),
      sync.checklist(v_fields -> 'checklist'),
      (v_fields ->> 'completed_at')::timestamptz,
      (v_fields ->> 'deleted_at')::timestamptz,
      (v_fields ->> 'captured_at')::timestamptz,
      (select coalesce(jsonb_object_agg(k, to_jsonb(v_edited_at)), '{}') from jsonb_object_keys(v_fields) as k),
      (select coalesce(jsonb_object_agg(k, to_jsonb(v_source)), '{}') from jsonb_object_keys(v_fields) as k)
    );
    return v_id;
  end if;

  v_fields := sync.task_priority_fields(v_fields, false);

  for v_key in select jsonb_object_keys(v_fields) loop
    -- Later edit wins; equal stamp is a replay (no-op); the AI never overwrites the owner.
    if (v_stamps ->> v_key is null or v_edited_at > (v_stamps ->> v_key)::timestamptz)
       and not (v_source = 'ai' and coalesce(v_sources ->> v_key, '') = 'owner') then
      v_apply := v_apply || jsonb_build_object(v_key, v_fields -> v_key);
    end if;
  end loop;

  if v_apply <> '{}' then
    update public.tasks t set
      title        = case when v_apply ? 'title' then v_apply ->> 'title' else t.title end,
      raw_input    = case when v_apply ? 'raw_input' then v_apply ->> 'raw_input' else t.raw_input end,
      due_date     = case when v_apply ? 'due_date' then (v_apply ->> 'due_date')::date else t.due_date end,
      -- A time only exists with a date: when the merged date is empty, so is the time.
      due_time     = case
                       when (case when v_apply ? 'due_date' then (v_apply ->> 'due_date')::date else t.due_date end) is null then null
                       when v_apply ? 'due_time' then (v_apply ->> 'due_time')::time
                       else t.due_time
                     end,
      priority     = case when v_apply ? 'priority' then (v_apply ->> 'priority')::smallint else t.priority end,
      important    = case when v_apply ? 'important' then (v_apply ->> 'important')::boolean else t.important end,
      urgent       = case when v_apply ? 'urgent' then (v_apply ->> 'urgent')::boolean else t.urgent end,
      start_date   = case when v_apply ? 'start_date' then (v_apply ->> 'start_date')::date else t.start_date end,
      start_time   = case
                       when (case when v_apply ? 'start_date' then (v_apply ->> 'start_date')::date else t.start_date end) is null then null
                       when v_apply ? 'start_time' then (v_apply ->> 'start_time')::time
                       else t.start_time
                     end,
      -- A duration is positive; anything else means none (normalised, never rejected).
      duration_minutes = case
                       when v_apply ? 'duration_minutes' then
                         case when (v_apply ->> 'duration_minutes')::integer > 0 then (v_apply ->> 'duration_minutes')::integer end
                       else t.duration_minutes
                     end,
      list_id      = case when v_apply ? 'list_id' then (v_apply ->> 'list_id')::uuid else t.list_id end,
      tag_ids      = case when v_apply ? 'tag_ids' then sync.uuid_set(v_apply -> 'tag_ids') else t.tag_ids end,
      parent_id    = case when v_apply ? 'parent_id' then nullif((v_apply ->> 'parent_id')::uuid, v_id) else t.parent_id end,
      checklist    = case when v_apply ? 'checklist' then sync.checklist(v_apply -> 'checklist') else t.checklist end,
      completed_at = case when v_apply ? 'completed_at' then (v_apply ->> 'completed_at')::timestamptz else t.completed_at end,
      deleted_at   = case when v_apply ? 'deleted_at' then (v_apply ->> 'deleted_at')::timestamptz else t.deleted_at end,
      captured_at  = case when v_apply ? 'captured_at' then (v_apply ->> 'captured_at')::timestamptz else t.captured_at end,
      field_edited_at = t.field_edited_at
        || (select jsonb_object_agg(k, to_jsonb(v_edited_at)) from jsonb_object_keys(v_apply) as k),
      field_source = t.field_source
        || (select jsonb_object_agg(k, to_jsonb(v_source)) from jsonb_object_keys(v_apply) as k)
    where t.id = v_id;
  end if;
  return v_id;
end;
$$;

