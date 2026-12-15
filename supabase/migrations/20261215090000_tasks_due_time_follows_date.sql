-- apply_task_changes, revised: date and time merge as a pair. Fields merge one by one, so
-- device A clearing the date and device B (offline, later) setting only a time produced a
-- time without a date, which the table rejects (23514). The batch then failed on every
-- retry and blocked that device's sync. Now an empty merged date clears the time instead.

create or replace function public.apply_task_changes(changes jsonb)
returns setof public.tasks
language plpgsql
security invoker
set search_path = ''
as $$
declare
  allowed constant text[] := array[
    'title', 'raw_input', 'due_date', 'due_time', 'priority',
    'completed_at', 'deleted_at', 'captured_at'
  ];
  change jsonb;
  v_task_id uuid;
  v_edited_at timestamptz;
  v_fields jsonb;
  v_stamps jsonb;
  v_apply jsonb;
  v_key text;
  v_ids uuid[] := '{}';
begin
  if changes is null or jsonb_typeof(changes) <> 'array' then
    raise exception 'changes must be a JSON array' using errcode = '22023';
  end if;

  for change in select value from jsonb_array_elements(changes) loop
    v_task_id := (change ->> 'task_id')::uuid;
    v_edited_at := (change ->> 'edited_at')::timestamptz;
    v_fields := change -> 'fields';

    if v_task_id is null or v_edited_at is null
       or v_fields is null or jsonb_typeof(v_fields) <> 'object' then
      raise exception 'each change needs task_id, edited_at and a fields object'
        using errcode = '22023';
    end if;

    for v_key in select jsonb_object_keys(v_fields) loop
      if not v_key = any (allowed) then
        raise exception 'unknown task field: %', v_key using errcode = '22023';
      end if;
    end loop;

    select t.field_edited_at into v_stamps
    from public.tasks t
    where t.id = v_task_id
    for update;

    if not found then
      if not (v_fields ? 'title' and v_fields ? 'raw_input' and v_fields ? 'captured_at') then
        raise exception 'a new task needs title, raw_input and captured_at'
          using errcode = '22023';
      end if;

      insert into public.tasks (
        id, owner_id, title, raw_input, due_date, due_time, priority,
        completed_at, deleted_at, captured_at, field_edited_at
      ) values (
        v_task_id,
        auth.uid(),
        v_fields ->> 'title',
        v_fields ->> 'raw_input',
        (v_fields ->> 'due_date')::date,
        case when v_fields ->> 'due_date' is null then null else (v_fields ->> 'due_time')::time end,
        coalesce((v_fields ->> 'priority')::smallint, 0),
        (v_fields ->> 'completed_at')::timestamptz,
        (v_fields ->> 'deleted_at')::timestamptz,
        (v_fields ->> 'captured_at')::timestamptz,
        (select coalesce(jsonb_object_agg(k, to_jsonb(v_edited_at)), '{}')
         from jsonb_object_keys(v_fields) as k)
      );
    else
      v_apply := '{}';
      for v_key in select jsonb_object_keys(v_fields) loop
        if v_stamps ->> v_key is null or v_edited_at > (v_stamps ->> v_key)::timestamptz then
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
          completed_at = case when v_apply ? 'completed_at' then (v_apply ->> 'completed_at')::timestamptz else t.completed_at end,
          deleted_at   = case when v_apply ? 'deleted_at' then (v_apply ->> 'deleted_at')::timestamptz else t.deleted_at end,
          captured_at  = case when v_apply ? 'captured_at' then (v_apply ->> 'captured_at')::timestamptz else t.captured_at end,
          field_edited_at = t.field_edited_at
            || (select jsonb_object_agg(k, to_jsonb(v_edited_at)) from jsonb_object_keys(v_apply) as k),
          updated_at = now()
        where t.id = v_task_id;
      end if;
    end if;

    if not v_task_id = any (v_ids) then
      v_ids := v_ids || v_task_id;
    end if;
  end loop;

  return query select t.* from public.tasks t where t.id = any (v_ids);
end;
$$;

revoke execute on function public.apply_task_changes(jsonb) from public, anon, service_role;
grant execute on function public.apply_task_changes(jsonb) to authenticated;
