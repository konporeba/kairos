-- S-10 phase 2: reminders on tasks, the owner's time zone in synced settings, and the rule
-- that turns reminders into moments (used by the reminders job, 20261225110000).
--
-- A reminder is relative to the task's due date, so it moves with it (roll-over, Move to…):
--   {"minutes": 0|5|15|30|60|1440}  before the due time (no due time: on the due day at 09:00);
--   {"days": 0..7, "at": "HH:MM"}    on the due day, or that many days before, at a local time.
-- At most 3 per task. The owner's alone (the AI never sets them). Without a due date: none.
-- The same rule runs on the device (src/lib/reminders.ts); the parity cases are shared.
-- Additive: one column with a default, two functions, and two merge functions redefined
-- (sync.apply_task_change from 20261223090000, sync.apply_setting_change from 20261221090000).

-- Like the device's reminderSet: valid shapes only, each once, at most 3, in order. Odd
-- shapes are dropped, never refused (a refused change would block the device's outbox).
create function sync.reminders(value jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_out jsonb := '[]';
  v_item jsonb;
  v_clean jsonb;
begin
  if value is null or jsonb_typeof(value) <> 'array' then
    return '[]';
  end if;
  for v_item in select e from jsonb_array_elements(value) as e loop
    exit when jsonb_array_length(v_out) >= 3;
    v_clean := case
      when jsonb_typeof(v_item) = 'object' and jsonb_typeof(v_item -> 'minutes') = 'number'
           and (v_item ->> 'minutes') in ('0', '5', '15', '30', '60', '1440')
        then jsonb_build_object('minutes', (v_item ->> 'minutes')::int)
      when jsonb_typeof(v_item) = 'object' and jsonb_typeof(v_item -> 'days') = 'number'
           and (v_item ->> 'days') ~ '^[0-7]$'
           and jsonb_typeof(v_item -> 'at') = 'string' and (v_item ->> 'at') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        then jsonb_build_object('days', (v_item ->> 'days')::int, 'at', v_item ->> 'at')
    end;
    if v_clean is not null and not v_out @> jsonb_build_array(v_clean) then
      v_out := v_out || jsonb_build_array(v_clean);
    end if;
  end loop;
  return v_out;
end;
$$;

revoke execute on function sync.reminders(jsonb) from public, anon;
grant execute on function sync.reminders(jsonb) to authenticated, service_role;

alter table public.tasks
  add column reminders jsonb not null default '[]'
  constraint tasks_reminders_check check (jsonb_typeof(reminders) = 'array' and jsonb_array_length(reminders) <= 3);
comment on column public.tasks.reminders is 'Reminders relative to the due date (owner only, at most 3): {"minutes": n} before the due time, or {"days": n, "at": "HH:MM"}.';

grant update (reminders) on public.tasks to authenticated;

-- When each reminder fires, in a time zone (pass sync.owner_time_zone(owner)). Matches the
-- device's reminderMoments: "1 day before" is 1440 minutes; a local time skipped by a DST
-- change counts with the offset before it.
create function sync.reminder_moments(p_due_date date, p_due_time time, p_reminders jsonb, p_time_zone text)
returns setof timestamptz
language sql
stable
set search_path = ''
as $$
  select distinct m
  from (
    select case
             when r ? 'minutes' and p_due_time is not null
               then ((p_due_date + p_due_time) at time zone p_time_zone) - make_interval(mins => (r ->> 'minutes')::int)
             when r ? 'minutes'
               then (p_due_date + time '09:00') at time zone p_time_zone
             else ((p_due_date - (r ->> 'days')::int) + (r ->> 'at')::time) at time zone p_time_zone
           end as m
    from jsonb_array_elements(sync.reminders(p_reminders)) as r
    where p_due_date is not null
  ) s
  order by m
$$;

revoke execute on function sync.reminder_moments(date, time, jsonb, text) from public, anon;
grant execute on function sync.reminder_moments(date, time, jsonb, text) to authenticated, service_role;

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
    'keywords', 'completed_at', 'deleted_at', 'captured_at', 'board_status', 'reminders'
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

  -- S-10: reminders are the owner's alone; the AI never sets them. Odd shapes are cleaned
  -- (sync.reminders), never refused.
  if v_fields ? 'reminders' and v_source = 'ai' then
    raise exception 'the AI may not set reminders' using errcode = '22023';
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
      completed_at, deleted_at, captured_at, board_status, reminders, field_edited_at, field_source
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
      case when v_fields ->> 'due_date' is null then '[]'::jsonb else sync.reminders(v_fields -> 'reminders') end,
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
      -- Reminders are relative to the due date: without a date there are none.
      reminders    = case
                       when (case when v_apply ? 'due_date' then (v_apply ->> 'due_date')::date else t.due_date end) is null then '[]'::jsonb
                       when v_apply ? 'reminders' then sync.reminders(v_apply -> 'reminders')
                       else t.reminders
                     end,
      field_edited_at = t.field_edited_at
        || (select jsonb_object_agg(k, to_jsonb(v_edited_at)) from jsonb_object_keys(v_apply) as k),
      field_source = t.field_source
        || (select jsonb_object_agg(k, to_jsonb(v_source)) from jsonb_object_keys(v_apply) as k)
    where t.id = v_id;
  end if;
  return v_id;
end;
$$;

-- The owner can now see and change their time zone (the app offers the device's zone).
create or replace function sync.apply_setting_change(change jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid := (change ->> 'row_id')::uuid;
  v_fields jsonb := change -> 'fields';
  v_at jsonb := to_jsonb((change ->> 'edited_at')::timestamptz);
  v_src jsonb := to_jsonb(coalesce(change ->> 'source', 'owner'));
  v_stamps jsonb;
  v_sources jsonb;
  v_apply jsonb;
begin
  perform sync.check_change(change, array['work_start', 'work_end', 'best_start', 'best_end', 'work_days', 'time_zone'], 'setting');
  if v_id is distinct from auth.uid() then
    raise exception 'a setting change must name the signed-in owner' using errcode = '42501';
  end if;
  -- Refuse a bad set before anything is written, whether or not it would win.
  if v_fields ? 'work_days' then
    perform sync.work_days(v_fields -> 'work_days');
  end if;
  -- S-10: a time zone Postgres knows (reminders, the roll-over and "today" use it).
  if v_fields ? 'time_zone' and not exists (select 1 from pg_catalog.pg_timezone_names where name = v_fields ->> 'time_zone') then
    raise exception 'unknown time zone: %', v_fields ->> 'time_zone' using errcode = '22023';
  end if;

  select s.field_edited_at, s.field_source into v_stamps, v_sources
  from public.owner_settings s where s.owner_id = v_id for update;

  if not found then
    insert into public.owner_settings (owner_id, field_edited_at, field_source) values (v_id, '{}', '{}');
    v_stamps := '{}';
    v_sources := '{}';
  end if;

  v_apply := sync.winning_fields(change, v_stamps, v_sources);
  if v_apply <> '{}' then
    update public.owner_settings s set
      work_start = case when v_apply ? 'work_start' then (v_apply ->> 'work_start')::time else s.work_start end,
      work_end   = case when v_apply ? 'work_end' then (v_apply ->> 'work_end')::time else s.work_end end,
      best_start = case when v_apply ? 'best_start' then (v_apply ->> 'best_start')::time else s.best_start end,
      best_end   = case when v_apply ? 'best_end' then (v_apply ->> 'best_end')::time else s.best_end end,
      work_days  = case when v_apply ? 'work_days' then sync.work_days(v_apply -> 'work_days') else s.work_days end,
      time_zone  = case when v_apply ? 'time_zone' then v_apply ->> 'time_zone' else s.time_zone end,
      field_edited_at = s.field_edited_at || sync.stamp(v_apply, v_at),
      field_source    = s.field_source || sync.stamp(v_apply, v_src)
    where s.owner_id = v_id;
  end if;
  return v_id;
end;
$$;
