-- S-02 phase 3: folders hold lists; a task is in at most one list (none = Inbox).
--
-- Both tables sync like tasks: ids come from the device, every field carries its edit time and
-- source, rows are soft-deleted. References (lists.folder_id, tasks.list_id) have no foreign
-- keys: a row may arrive before the one it points to (same batch or another device), and a
-- reference to an unknown or deleted row reads as "none" (no folder / Inbox) on the device.

create table public.folders (
  id uuid primary key,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (length(btrim(name)) > 0),
  deleted_at timestamptz,
  field_edited_at jsonb not null default '{}',
  field_source jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.lists (
  id uuid primary key,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  folder_id uuid,
  name text not null check (length(btrim(name)) > 0),
  colour text,
  deleted_at timestamptz,
  field_edited_at jsonb not null default '{}',
  field_source jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.tasks add column list_id uuid;
comment on column public.tasks.list_id is 'The task''s list; null, unknown or deleted = Inbox. No FK: see migration notes.';

create index folders_owner_updated_at_idx on public.folders (owner_id, updated_at);
create index lists_owner_updated_at_idx on public.lists (owner_id, updated_at);

create trigger folders_set_updated_at before update on public.folders
  for each row execute function public.set_updated_at();
create trigger lists_set_updated_at before update on public.lists
  for each row execute function public.set_updated_at();

alter table public.folders enable row level security;
alter table public.lists enable row level security;

create policy "owner can read own folders" on public.folders for select to authenticated
  using (owner_id = (select auth.uid()));
create policy "owner can insert own folders" on public.folders for insert to authenticated
  with check (owner_id = (select auth.uid()));
create policy "owner can update own folders" on public.folders for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

create policy "owner can read own lists" on public.lists for select to authenticated
  using (owner_id = (select auth.uid()));
create policy "owner can insert own lists" on public.lists for insert to authenticated
  with check (owner_id = (select auth.uid()));
create policy "owner can update own lists" on public.lists for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

-- No delete policies: folders and lists are soft-deleted through deleted_at.

-- Shared checks and the per-field "may this change set it" rule, for the folder/list merges.
create function sync.check_change(change jsonb, allowed text[], what text)
returns void
language plpgsql
stable
set search_path = ''
as $$
declare
  v_key text;
begin
  if (change ->> 'row_id') is null or (change ->> 'edited_at') is null
     or change -> 'fields' is null or jsonb_typeof(change -> 'fields') <> 'object' then
    raise exception 'each change needs row_id, edited_at and a fields object' using errcode = '22023';
  end if;
  if coalesce(change ->> 'source', 'owner') not in ('owner', 'ai') then
    raise exception 'unknown change source: %', change ->> 'source' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(change -> 'fields') loop
    if not v_key = any (allowed) then
      raise exception 'unknown % field: %', what, v_key using errcode = '22023';
    end if;
  end loop;
end;
$$;

-- The fields of a change that win over the row's stamps (later edit wins, equal is a replay,
-- the AI never overwrites the owner). A blank name never wins: it keeps the previous name.
create function sync.winning_fields(change jsonb, stamps jsonb, sources jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(f.key, f.value), '{}')
  from jsonb_each(change -> 'fields') as f
  where (stamps ->> f.key is null or (change ->> 'edited_at')::timestamptz > (stamps ->> f.key)::timestamptz)
    and not (coalesce(change ->> 'source', 'owner') = 'ai' and coalesce(sources ->> f.key, '') = 'owner')
    and not (f.key = 'name' and length(btrim(coalesce(f.value #>> '{}', ''))) = 0)
$$;

create function sync.stamp(fields jsonb, value jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(k, value), '{}') from jsonb_object_keys(fields) as k
$$;

create function sync.apply_folder_change(change jsonb)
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
  perform sync.check_change(change, array['name', 'deleted_at'], 'folder');

  select f.field_edited_at, f.field_source into v_stamps, v_sources
  from public.folders f where f.id = v_id for update;

  if not found then
    insert into public.folders (id, owner_id, name, deleted_at, field_edited_at, field_source)
    values (
      v_id, auth.uid(),
      coalesce(nullif(btrim(v_fields ->> 'name'), ''), 'Untitled'),
      (v_fields ->> 'deleted_at')::timestamptz,
      sync.stamp(v_fields, v_at), sync.stamp(v_fields, v_src)
    );
    return v_id;
  end if;

  v_apply := sync.winning_fields(change, v_stamps, v_sources);
  if v_apply <> '{}' then
    update public.folders f set
      name       = case when v_apply ? 'name' then btrim(v_apply ->> 'name') else f.name end,
      deleted_at = case when v_apply ? 'deleted_at' then (v_apply ->> 'deleted_at')::timestamptz else f.deleted_at end,
      field_edited_at = f.field_edited_at || sync.stamp(v_apply, v_at),
      field_source    = f.field_source || sync.stamp(v_apply, v_src)
    where f.id = v_id;
  end if;
  return v_id;
end;
$$;

create function sync.apply_list_change(change jsonb)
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
  perform sync.check_change(change, array['name', 'folder_id', 'colour', 'deleted_at'], 'list');

  select l.field_edited_at, l.field_source into v_stamps, v_sources
  from public.lists l where l.id = v_id for update;

  if not found then
    insert into public.lists (id, owner_id, folder_id, name, colour, deleted_at, field_edited_at, field_source)
    values (
      v_id, auth.uid(),
      (v_fields ->> 'folder_id')::uuid,
      coalesce(nullif(btrim(v_fields ->> 'name'), ''), 'Untitled'),
      v_fields ->> 'colour',
      (v_fields ->> 'deleted_at')::timestamptz,
      sync.stamp(v_fields, v_at), sync.stamp(v_fields, v_src)
    );
    return v_id;
  end if;

  v_apply := sync.winning_fields(change, v_stamps, v_sources);
  if v_apply <> '{}' then
    update public.lists l set
      name       = case when v_apply ? 'name' then btrim(v_apply ->> 'name') else l.name end,
      folder_id  = case when v_apply ? 'folder_id' then (v_apply ->> 'folder_id')::uuid else l.folder_id end,
      colour     = case when v_apply ? 'colour' then v_apply ->> 'colour' else l.colour end,
      deleted_at = case when v_apply ? 'deleted_at' then (v_apply ->> 'deleted_at')::timestamptz else l.deleted_at end,
      field_edited_at = l.field_edited_at || sync.stamp(v_apply, v_at),
      field_source    = l.field_source || sync.stamp(v_apply, v_src)
    where l.id = v_id;
  end if;
  return v_id;
end;
$$;

revoke execute on function sync.check_change(jsonb, text[], text) from public, anon, service_role;
revoke execute on function sync.winning_fields(jsonb, jsonb, jsonb) from public, anon, service_role;
revoke execute on function sync.stamp(jsonb, jsonb) from public, anon, service_role;
revoke execute on function sync.apply_folder_change(jsonb) from public, anon, service_role;
revoke execute on function sync.apply_list_change(jsonb) from public, anon, service_role;
grant execute on function sync.check_change(jsonb, text[], text) to authenticated;
grant execute on function sync.winning_fields(jsonb, jsonb, jsonb) to authenticated;
grant execute on function sync.stamp(jsonb, jsonb) to authenticated;
grant execute on function sync.apply_folder_change(jsonb) to authenticated;
grant execute on function sync.apply_list_change(jsonb) to authenticated;

-- Tasks: list_id joins the merge (same function as phase 2 plus list_id).
create or replace function sync.apply_task_change(change jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  allowed constant text[] := array[
    'title', 'raw_input', 'due_date', 'due_time', 'priority', 'important', 'urgent',
    'start_date', 'start_time', 'duration_minutes', 'list_id', 'completed_at', 'deleted_at', 'captured_at'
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
      start_date, start_time, duration_minutes, list_id,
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

-- The one write entry point, now for folders and lists too. Returns the affected rows per
-- entity: {"task": [...], "folder": [...], "list": [...]}.
create or replace function public.apply_changes(changes jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  change jsonb;
  v_task_ids uuid[] := '{}';
  v_folder_ids uuid[] := '{}';
  v_list_ids uuid[] := '{}';
begin
  if changes is null or jsonb_typeof(changes) <> 'array' then
    raise exception 'changes must be a JSON array' using errcode = '22023';
  end if;

  for change in select value from jsonb_array_elements(changes) loop
    case change ->> 'entity'
      when 'task' then v_task_ids := v_task_ids || sync.apply_task_change(change);
      when 'folder' then v_folder_ids := v_folder_ids || sync.apply_folder_change(change);
      when 'list' then v_list_ids := v_list_ids || sync.apply_list_change(change);
      else
        raise exception 'unknown entity: %', coalesce(change ->> 'entity', '(none)') using errcode = '22023';
    end case;
  end loop;

  return jsonb_build_object(
    'task', coalesce((select jsonb_agg(to_jsonb(t)) from public.tasks t where t.id = any (v_task_ids)), '[]'),
    'folder', coalesce((select jsonb_agg(to_jsonb(f)) from public.folders f where f.id = any (v_folder_ids)), '[]'),
    'list', coalesce((select jsonb_agg(to_jsonb(l)) from public.lists l where l.id = any (v_list_ids)), '[]')
  );
end;
$$;
