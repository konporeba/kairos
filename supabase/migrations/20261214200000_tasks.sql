-- tasks: the owner's tasks. Ids are generated on the device so a capture can be stored
-- offline first and synced later; field_edited_at holds, per field, the device time of the
-- edit that set it, so apply_task_changes can merge offline edits field by field
-- (later edit wins) and replays are harmless. Rows are soft-deleted (deleted_at), never removed.

create table public.tasks (
  id uuid primary key,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text not null check (length(btrim(title)) > 0),
  raw_input text not null,
  due_date date,
  due_time time,
  priority smallint not null default 0 check (priority between 0 and 3), -- 0 none, 1 low, 2 medium, 3 high
  completed_at timestamptz,
  deleted_at timestamptz,
  captured_at timestamptz not null,
  field_edited_at jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint tasks_due_time_needs_date check (due_time is null or due_date is not null)
);

create index tasks_owner_deleted_completed_idx
  on public.tasks (owner_id, deleted_at, completed_at);

alter table public.tasks enable row level security;

create policy "owner can read own tasks"
  on public.tasks for select
  to authenticated
  using (owner_id = (select auth.uid()));

create policy "owner can insert own tasks"
  on public.tasks for insert
  to authenticated
  with check (owner_id = (select auth.uid()));

create policy "owner can update own tasks"
  on public.tasks for update
  to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

-- No delete policy: tasks are soft-deleted through deleted_at.

-- apply_task_changes: applies a batch of device changes in order.
-- Each change: { "id": uuid, "task_id": uuid, "edited_at": timestamptz, "fields": { ... } }.
-- Unknown task → inserted (needs title, raw_input, captured_at), every given field stamped edited_at.
-- Known task → each field written only when edited_at is later than that field's stamp
-- (equal → no-op, so replaying a change changes nothing). Runs as the caller, so RLS applies:
-- another owner's task is invisible here and its id cannot be inserted again (primary key).
create function public.apply_task_changes(changes jsonb)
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
        (v_fields ->> 'due_time')::time,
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
          due_time     = case when v_apply ? 'due_time' then (v_apply ->> 'due_time')::time else t.due_time end,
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
