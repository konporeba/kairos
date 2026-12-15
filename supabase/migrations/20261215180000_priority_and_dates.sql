-- S-02 phase 2: importance + urgency (Eisenhower quadrant derived on the device), start
-- date/time and duration.
--
-- important: null = not marked (treated as not important), true/false = the owner's mark.
-- urgent:    null = automatic (follows the due date), true/false = the owner's override.
-- priority (S-01, 0..3) is no longer written by the app. A change that still carries it (an app
-- version cached before this change) is translated to important/urgent here; the column stays
-- readable until the end of S-02 so an app rollback inside S-02 loses nothing.
--
-- Conversion: 3 → important + urgent; 2 → important; 1 → not important; 0 → nothing marked.

alter table public.tasks
  add column important boolean,
  add column urgent boolean,
  add column start_date date,
  add column start_time time,
  add column duration_minutes integer;

comment on column public.tasks.important is 'Owner''s importance mark; null = not marked.';
comment on column public.tasks.urgent is 'Owner''s urgency override; null = automatic from the due date.';
comment on column public.tasks.priority is 'S-01 priority, superseded by important/urgent; dropped at the end of S-02.';

-- Existing priorities. Marks inherit the priority's edit time; an unmarked field gets no stamp,
-- so it stays free for the AI to fill later (S-04).
update public.tasks t set
  important = case t.priority when 3 then true when 2 then true when 1 then false end,
  urgent    = case t.priority when 3 then true end,
  field_edited_at = t.field_edited_at
    || jsonb_build_object('important', coalesce(t.field_edited_at -> 'priority', to_jsonb(t.captured_at)))
    || case when t.priority = 3
         then jsonb_build_object('urgent', coalesce(t.field_edited_at -> 'priority', to_jsonb(t.captured_at)))
         else '{}' end,
  field_source = t.field_source
    || jsonb_build_object('important', coalesce(t.field_source -> 'priority', '"owner"'))
    || case when t.priority = 3 then jsonb_build_object('urgent', coalesce(t.field_source -> 'priority', '"owner"')) else '{}' end
where t.priority between 1 and 3;

-- An S-01 priority in a change → important/urgent fields (unless the change sets them itself).
-- A new task with priority 0 marks nothing; an edit to priority 0 clears both marks.
create function sync.task_priority_fields(fields jsonb, is_new boolean)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case
    when not (fields ? 'priority') or fields ? 'important' or fields ? 'urgent' then fields
    else fields || case (fields ->> 'priority')::int
      when 3 then '{"important": true, "urgent": true}'::jsonb
      when 2 then '{"important": true, "urgent": null}'::jsonb
      when 1 then '{"important": false, "urgent": null}'::jsonb
      else case when is_new then '{}'::jsonb else '{"important": null, "urgent": null}'::jsonb end
    end
  end
$$;

revoke execute on function sync.task_priority_fields(jsonb, boolean) from public, anon, service_role;
grant execute on function sync.task_priority_fields(jsonb, boolean) to authenticated;

create or replace function sync.apply_task_change(change jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  allowed constant text[] := array[
    'title', 'raw_input', 'due_date', 'due_time', 'priority', 'important', 'urgent',
    'start_date', 'start_time', 'duration_minutes', 'completed_at', 'deleted_at', 'captured_at'
  ];
  v_id uuid := (change ->> 'row_id')::uuid;
  v_edited_at timestamptz := (change ->> 'edited_at')::timestamptz;
  v_source text := coalesce(change ->> 'source', 'owner');
  v_fields jsonb := change -> 'fields';
  v_stamps jsonb;
  v_sources jsonb;
  v_apply jsonb := '{}';
  v_key text;
  v_start date;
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
      start_date, start_time, duration_minutes,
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
