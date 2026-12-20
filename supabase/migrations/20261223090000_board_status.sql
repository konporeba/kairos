-- S-08 phase 2: a board status for open tasks (To do / Doing on the Kanban board; Done is
-- completed_at). Additive: existing tasks become 'todo'. The owner sets it; the AI never does.
-- sync.apply_task_change is redefined from 20261219120000_ai_sort_review_fixes.sql with only
-- board_status added (allowed field, insert, update) and the owner-only check.

alter table public.tasks
  add column board_status text not null default 'todo'
  constraint tasks_board_status_check check (board_status in ('todo', 'doing'));
comment on column public.tasks.board_status is 'Kanban column of an open task: todo or doing (owner only; Done = completed_at).';

grant update (board_status) on public.tasks to authenticated;

create or replace function sync.apply_task_change(change jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  allowed constant text[] := array[
    'title', 'raw_input', 'due_date', 'due_time', 'important', 'urgent',
    'start_date', 'start_time', 'duration_minutes', 'list_id', 'tag_ids', 'parent_id', 'checklist',
    'keywords', 'completed_at', 'deleted_at', 'captured_at', 'board_status'
  ];
  v_id uuid := (change ->> 'row_id')::uuid;
  v_edited_at timestamptz := (change ->> 'edited_at')::timestamptz;
  v_source text := coalesce(change ->> 'source', 'owner');
  v_fields jsonb := change -> 'fields';
  v_stamps jsonb;
  v_sources jsonb;
  v_due_time time;
  v_start_time time;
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
  -- S-08: the board status is the owner's alone; the AI never sets it.
  if v_fields ? 'board_status' then
    if v_source = 'ai' then
      raise exception 'the AI may not set board_status' using errcode = '22023';
    end if;
    if coalesce(v_fields ->> 'board_status', '') not in ('todo', 'doing') then
      raise exception 'board_status must be todo or doing' using errcode = '22023';
    end if;
  end if;

  select t.field_edited_at, t.field_source, t.due_time, t.start_time
  into v_stamps, v_sources, v_due_time, v_start_time
  from public.tasks t
  where t.id = v_id
  for update;

  if not found then
    if not (v_fields ? 'title' and v_fields ? 'raw_input' and v_fields ? 'captured_at') then
      raise exception 'a new task needs title, raw_input and captured_at' using errcode = '22023';
    end if;
    insert into public.tasks (
      id, owner_id, title, raw_input, due_date, due_time, important, urgent,
      start_date, start_time, duration_minutes, list_id, tag_ids, parent_id, checklist, keywords,
      completed_at, deleted_at, captured_at, board_status, field_edited_at, field_source
    ) values (
      v_id,
      auth.uid(),
      v_fields ->> 'title',
      v_fields ->> 'raw_input',
      (v_fields ->> 'due_date')::date,
      case when v_fields ->> 'due_date' is null then null else (v_fields ->> 'due_time')::time end,
      (v_fields ->> 'important')::boolean,
      (v_fields ->> 'urgent')::boolean,
      (v_fields ->> 'start_date')::date,
      case when v_fields ->> 'start_date' is null then null else (v_fields ->> 'start_time')::time end,
      sync.duration(v_fields -> 'duration_minutes'),
      sync.uuid_or_null(v_fields ->> 'list_id'),
      sync.uuid_set(v_fields -> 'tag_ids'),
      nullif(sync.uuid_or_null(v_fields ->> 'parent_id'), v_id),
      sync.checklist(v_fields -> 'checklist'),
      sync.text_set(v_fields -> 'keywords'),
      (v_fields ->> 'completed_at')::timestamptz,
      (v_fields ->> 'deleted_at')::timestamptz,
      (v_fields ->> 'captured_at')::timestamptz,
      coalesce(v_fields ->> 'board_status', 'todo'),
      (select coalesce(jsonb_object_agg(k, to_jsonb(v_edited_at)), '{}') from jsonb_object_keys(v_fields) as k),
      (select coalesce(jsonb_object_agg(k, to_jsonb(v_source)), '{}') from jsonb_object_keys(v_fields) as k)
    );
    return v_id;
  end if;

  for v_key in select jsonb_object_keys(v_fields) loop
    -- Later edit wins; equal stamp is a replay (no-op); the AI never overwrites the owner,
    -- except a title still exactly as captured (the AI may correct it once; see header).
    -- The owner always beats a value the AI set, whatever the stamps (review F3): an edit made
    -- offline before the AI ran still wins when it arrives. Not the capture itself (stamped at
    -- captured_at): a re-sent capture must not undo the AI's fix of the captured title.
    if (v_stamps ->> v_key is null or v_edited_at > (v_stamps ->> v_key)::timestamptz
        or (v_source = 'owner' and coalesce(v_sources ->> v_key, '') = 'ai'
            and v_edited_at > coalesce((v_stamps ->> 'captured_at')::timestamptz, '-infinity')))
       and not (v_source = 'ai' and coalesce(v_sources ->> v_key, '') = 'owner'
                and not (v_key = 'title'
                         and (v_stamps ->> 'title')::timestamptz is not distinct from (v_stamps ->> 'captured_at')::timestamptz)) then
      v_apply := v_apply || jsonb_build_object(v_key, v_fields -> v_key);
    end if;
  end loop;

  -- F5: the AI never empties a date whose time the owner set.
  if v_source = 'ai' then
    if v_apply ? 'due_date' and v_apply ->> 'due_date' is null
       and v_due_time is not null and coalesce(v_sources ->> 'due_time', '') = 'owner' then
      v_apply := v_apply - 'due_date';
    end if;
    if v_apply ? 'start_date' and v_apply ->> 'start_date' is null
       and v_start_time is not null and coalesce(v_sources ->> 'start_time', '') = 'owner' then
      v_apply := v_apply - 'start_date';
    end if;
  end if;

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
      important    = case when v_apply ? 'important' then (v_apply ->> 'important')::boolean else t.important end,
      urgent       = case when v_apply ? 'urgent' then (v_apply ->> 'urgent')::boolean else t.urgent end,
      start_date   = case when v_apply ? 'start_date' then (v_apply ->> 'start_date')::date else t.start_date end,
      start_time   = case
                       when (case when v_apply ? 'start_date' then (v_apply ->> 'start_date')::date else t.start_date end) is null then null
                       when v_apply ? 'start_time' then (v_apply ->> 'start_time')::time
                       else t.start_time
                     end,
      duration_minutes = case when v_apply ? 'duration_minutes' then sync.duration(v_apply -> 'duration_minutes') else t.duration_minutes end,
      list_id      = case when v_apply ? 'list_id' then sync.uuid_or_null(v_apply ->> 'list_id') else t.list_id end,
      tag_ids      = case when v_apply ? 'tag_ids' then sync.uuid_set(v_apply -> 'tag_ids') else t.tag_ids end,
      parent_id    = case when v_apply ? 'parent_id' then nullif(sync.uuid_or_null(v_apply ->> 'parent_id'), v_id) else t.parent_id end,
      checklist    = case when v_apply ? 'checklist' then sync.checklist(v_apply -> 'checklist') else t.checklist end,
      keywords     = case when v_apply ? 'keywords' then sync.text_set(v_apply -> 'keywords') else t.keywords end,
      completed_at = case when v_apply ? 'completed_at' then (v_apply ->> 'completed_at')::timestamptz else t.completed_at end,
      deleted_at   = case when v_apply ? 'deleted_at' then (v_apply ->> 'deleted_at')::timestamptz else t.deleted_at end,
      captured_at  = case when v_apply ? 'captured_at' then (v_apply ->> 'captured_at')::timestamptz else t.captured_at end,
      board_status = case when v_apply ? 'board_status' then v_apply ->> 'board_status' else t.board_status end,
      field_edited_at = t.field_edited_at
        || (select jsonb_object_agg(k, to_jsonb(v_edited_at)) from jsonb_object_keys(v_apply) as k),
      field_source = t.field_source
        || (select jsonb_object_agg(k, to_jsonb(v_source)) from jsonb_object_keys(v_apply) as k)
    where t.id = v_id;
  end if;
  return v_id;
end;
$$;
