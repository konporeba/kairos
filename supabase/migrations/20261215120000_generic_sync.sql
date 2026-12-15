-- S-02 phase 1: one sync entry point for every kind of data, with per-field provenance.
--
-- apply_changes(changes) takes changes {id, entity, row_id, edited_at, source, fields} for
-- any whitelisted entity (only 'task' so far) and merges them field by field like
-- apply_task_changes did: a field is written when the change is later than that field's last
-- edit. New: every field also records who set it (field_source: 'owner' or 'ai'), and an 'ai'
-- change never overwrites a field the owner set (PRD: the AI never overwrites what the owner
-- set by hand). updated_at is now kept by a trigger so devices can fetch only changed rows.
--
-- apply_task_changes stays, as a wrapper, for app versions cached before this change; it is
-- removed at the end of S-02.

alter table public.tasks
  add column field_source jsonb not null default '{}';

comment on column public.tasks.field_source is
  'Per field (server field names), who set it: owner or ai. Written with field_edited_at.';

-- Everything set before provenance existed was set by the owner.
update public.tasks t
set field_source = (
  select coalesce(jsonb_object_agg(k, 'owner'), '{}')
  from jsonb_object_keys(t.field_edited_at) as k
);

create trigger tasks_set_updated_at
  before update on public.tasks
  for each row execute function public.set_updated_at();

create index tasks_owner_updated_at_idx on public.tasks (owner_id, updated_at);

-- Per-entity merge functions live outside the API schema, so they are only reachable through
-- apply_changes (and the S-01 wrapper). They run as the caller: RLS still applies.
create schema if not exists sync;
revoke all on schema sync from public;
grant usage on schema sync to authenticated;

-- Merges one change into public.tasks; returns the task id.
create function sync.apply_task_change(change jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  allowed constant text[] := array[
    'title', 'raw_input', 'due_date', 'due_time', 'priority',
    'completed_at', 'deleted_at', 'captured_at'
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

    insert into public.tasks (
      id, owner_id, title, raw_input, due_date, due_time, priority,
      completed_at, deleted_at, captured_at, field_edited_at, field_source
    ) values (
      v_id,
      auth.uid(),
      v_fields ->> 'title',
      v_fields ->> 'raw_input',
      (v_fields ->> 'due_date')::date,
      case when v_fields ->> 'due_date' is null then null else (v_fields ->> 'due_time')::time end,
      coalesce((v_fields ->> 'priority')::smallint, 0),
      (v_fields ->> 'completed_at')::timestamptz,
      (v_fields ->> 'deleted_at')::timestamptz,
      (v_fields ->> 'captured_at')::timestamptz,
      (select coalesce(jsonb_object_agg(k, to_jsonb(v_edited_at)), '{}') from jsonb_object_keys(v_fields) as k),
      (select coalesce(jsonb_object_agg(k, to_jsonb(v_source)), '{}') from jsonb_object_keys(v_fields) as k)
    );
    return v_id;
  end if;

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

revoke execute on function sync.apply_task_change(jsonb) from public, anon, service_role;
grant execute on function sync.apply_task_change(jsonb) to authenticated;

-- The one write entry point. Returns the affected rows per entity, as the table now has them:
-- {"task": [ ...rows ]}.
create function public.apply_changes(changes jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  change jsonb;
  v_task_ids uuid[] := '{}';
  v_id uuid;
begin
  if changes is null or jsonb_typeof(changes) <> 'array' then
    raise exception 'changes must be a JSON array' using errcode = '22023';
  end if;

  for change in select value from jsonb_array_elements(changes) loop
    case change ->> 'entity'
      when 'task' then
        v_id := sync.apply_task_change(change);
        if not v_id = any (v_task_ids) then v_task_ids := v_task_ids || v_id; end if;
      else
        raise exception 'unknown entity: %', coalesce(change ->> 'entity', '(none)') using errcode = '22023';
    end case;
  end loop;

  return jsonb_build_object(
    'task', coalesce((select jsonb_agg(to_jsonb(t)) from public.tasks t where t.id = any (v_task_ids)), '[]')
  );
end;
$$;

revoke execute on function public.apply_changes(jsonb) from public, anon, service_role;
grant execute on function public.apply_changes(jsonb) to authenticated;

-- S-01 shape ({id, task_id, edited_at, fields}, always the owner) for cached app versions.
create or replace function public.apply_task_changes(changes jsonb)
returns setof public.tasks
language plpgsql
security invoker
set search_path = ''
as $$
declare
  change jsonb;
  v_ids uuid[] := '{}';
  v_id uuid;
begin
  if changes is null or jsonb_typeof(changes) <> 'array' then
    raise exception 'changes must be a JSON array' using errcode = '22023';
  end if;

  for change in select value from jsonb_array_elements(changes) loop
    if change ->> 'task_id' is null then
      raise exception 'each change needs task_id, edited_at and a fields object' using errcode = '22023';
    end if;
    v_id := sync.apply_task_change(
      (change - 'task_id' - 'source') || jsonb_build_object('row_id', change -> 'task_id', 'source', 'owner')
    );
    if not v_id = any (v_ids) then v_ids := v_ids || v_id; end if;
  end loop;

  return query select t.* from public.tasks t where t.id = any (v_ids);
end;
$$;
