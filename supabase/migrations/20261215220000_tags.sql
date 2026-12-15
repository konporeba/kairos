-- S-02 phase 4: flat coloured tags, held as a set (tasks.tag_ids) on each task.
--
-- Tags sync like lists (device ids, per-field stamps and sources, soft delete). A task's tag set
-- is one field: later edit wins for the whole set, with duplicates removed. No foreign keys: a
-- tag id may arrive before its tag (a tag created in a capture is queued first, but another
-- device may still be behind), and an unknown or deleted tag is simply not shown.

create table public.tags (
  id uuid primary key,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (length(btrim(name)) > 0),
  colour text,
  deleted_at timestamptz,
  field_edited_at jsonb not null default '{}',
  field_source jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.tasks add column tag_ids uuid[] not null default '{}';
comment on column public.tasks.tag_ids is 'The task''s tags, no duplicates; unknown or deleted ids are not shown. No FK: see migration notes.';

create index tags_owner_updated_at_idx on public.tags (owner_id, updated_at);

create trigger tags_set_updated_at before update on public.tags
  for each row execute function public.set_updated_at();

alter table public.tags enable row level security;

create policy "owner can read own tags" on public.tags for select to authenticated
  using (owner_id = (select auth.uid()));
create policy "owner can insert own tags" on public.tags for insert to authenticated
  with check (owner_id = (select auth.uid()));
create policy "owner can update own tags" on public.tags for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

-- No delete policy: tags are soft-deleted through deleted_at.

-- A JSON array of ids as a set: duplicates and nulls dropped, first-seen order kept; anything
-- that is not an array is the empty set (normalised, never rejected).
create function sync.uuid_set(value jsonb)
returns uuid[]
language sql
immutable
set search_path = ''
as $$
  select coalesce(array_agg(s.id order by s.first), '{}')
  from (
    select e.v::uuid as id, min(e.ord) as first
    from jsonb_array_elements_text(case when jsonb_typeof(value) = 'array' then value else '[]' end)
      with ordinality as e(v, ord)
    where e.v is not null
    group by e.v::uuid
  ) s
$$;

create function sync.apply_tag_change(change jsonb)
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
  perform sync.check_change(change, array['name', 'colour', 'deleted_at'], 'tag');

  select l.field_edited_at, l.field_source into v_stamps, v_sources
  from public.tags l where l.id = v_id for update;

  if not found then
    insert into public.tags (id, owner_id, name, colour, deleted_at, field_edited_at, field_source)
    values (
      v_id, auth.uid(),
      coalesce(nullif(btrim(v_fields ->> 'name'), ''), 'Untitled'),
      v_fields ->> 'colour',
      (v_fields ->> 'deleted_at')::timestamptz,
      sync.stamp(v_fields, v_at), sync.stamp(v_fields, v_src)
    );
    return v_id;
  end if;

  v_apply := sync.winning_fields(change, v_stamps, v_sources);
  if v_apply <> '{}' then
    update public.tags l set
      name       = case when v_apply ? 'name' then btrim(v_apply ->> 'name') else l.name end,
      colour     = case when v_apply ? 'colour' then v_apply ->> 'colour' else l.colour end,
      deleted_at = case when v_apply ? 'deleted_at' then (v_apply ->> 'deleted_at')::timestamptz else l.deleted_at end,
      field_edited_at = l.field_edited_at || sync.stamp(v_apply, v_at),
      field_source    = l.field_source || sync.stamp(v_apply, v_src)
    where l.id = v_id;
  end if;
  return v_id;
end;
$$;

revoke execute on function sync.uuid_set(jsonb) from public, anon, service_role;
revoke execute on function sync.apply_tag_change(jsonb) from public, anon, service_role;
grant execute on function sync.uuid_set(jsonb) to authenticated;
grant execute on function sync.apply_tag_change(jsonb) to authenticated;

-- Tasks: tag_ids joins the merge (same function as phase 3 plus tag_ids, one field).
create or replace function sync.apply_task_change(change jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  allowed constant text[] := array[
    'title', 'raw_input', 'due_date', 'due_time', 'priority', 'important', 'urgent',
    'start_date', 'start_time', 'duration_minutes', 'list_id', 'tag_ids', 'completed_at', 'deleted_at', 'captured_at'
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
      start_date, start_time, duration_minutes, list_id, tag_ids,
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

-- The one write entry point, now for tags too. Returns the affected rows per entity:
-- {"task": [...], "folder": [...], "list": [...], "tag": [...]}.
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
  v_tag_ids uuid[] := '{}';
begin
  if changes is null or jsonb_typeof(changes) <> 'array' then
    raise exception 'changes must be a JSON array' using errcode = '22023';
  end if;

  for change in select value from jsonb_array_elements(changes) loop
    case change ->> 'entity'
      when 'task' then v_task_ids := v_task_ids || sync.apply_task_change(change);
      when 'folder' then v_folder_ids := v_folder_ids || sync.apply_folder_change(change);
      when 'list' then v_list_ids := v_list_ids || sync.apply_list_change(change);
      when 'tag' then v_tag_ids := v_tag_ids || sync.apply_tag_change(change);
      else
        raise exception 'unknown entity: %', coalesce(change ->> 'entity', '(none)') using errcode = '22023';
    end case;
  end loop;

  return jsonb_build_object(
    'task', coalesce((select jsonb_agg(to_jsonb(t)) from public.tasks t where t.id = any (v_task_ids)), '[]'),
    'folder', coalesce((select jsonb_agg(to_jsonb(f)) from public.folders f where f.id = any (v_folder_ids)), '[]'),
    'list', coalesce((select jsonb_agg(to_jsonb(l)) from public.lists l where l.id = any (v_list_ids)), '[]'),
    'tag', coalesce((select jsonb_agg(to_jsonb(g)) from public.tags g where g.id = any (v_tag_ids)), '[]')
  );
end;
$$;
