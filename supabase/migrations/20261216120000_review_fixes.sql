-- S-02 review fixes (context/changes/organise-tasks-review-fixes/reviews/impl-review.md).
-- Not destructive: replaces functions only; no table or data changes.
--
-- F6: values the device keeps are normalised here too, never refused: a duration is rounded
--     to whole minutes; ids that are not uuids are dropped (tag_ids) or become none
--     (list_id, parent_id).
-- F7: a change to an unknown folder, list or tag creates it only when it carries `name`
--     (a blank name still makes "Untitled", as on the device); otherwise it is refused, as a
--     partial task create is, instead of creating a stray "Untitled" row.
-- F9: names are trimmed of the same whitespace as JavaScript's trim(), not only spaces.

-- --- Helpers -----------------------------------------------------------------------------

-- Whitespace as JavaScript's String.prototype.trim() removes it.
create function sync.trim_name(value text)
returns text
language sql
immutable
set search_path = ''
as $$
  select regexp_replace(
    value,
    '^[\s   -     　﻿]+|[\s   -     　﻿]+$',
    '', 'g')
$$;

-- A uuid in canonical form (any case), else null.
create function sync.uuid_or_null(value text)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select case
    when value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then value::uuid
  end
$$;

-- A duration in whole minutes: a positive number, rounded; anything else means none.
create function sync.duration(value jsonb)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case
    when jsonb_typeof(value) = 'number' and round(value::numeric) between 1 and 2147483647
      then round(value::numeric)::integer
  end
$$;

-- Same signature as before: non-uuid entries are now dropped instead of raising.
create or replace function sync.uuid_set(value jsonb)
returns uuid[]
language sql
immutable
set search_path = ''
as $$
  select coalesce(array_agg(s.id order by s.first), '{}')
  from (
    select sync.uuid_or_null(e.v) as id, min(e.ord) as first
    from jsonb_array_elements_text(case when jsonb_typeof(value) = 'array' then value else '[]' end)
      with ordinality as e(v, ord)
    where sync.uuid_or_null(e.v) is not null
    group by sync.uuid_or_null(e.v)
  ) s
$$;

create or replace function sync.winning_fields(change jsonb, stamps jsonb, sources jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(f.key, f.value), '{}')
  from jsonb_each(change -> 'fields') as f
  where (stamps ->> f.key is null or (change ->> 'edited_at')::timestamptz > (stamps ->> f.key)::timestamptz)
    and not (coalesce(change ->> 'source', 'owner') = 'ai' and coalesce(sources ->> f.key, '') = 'owner')
    and not (f.key = 'name' and length(sync.trim_name(coalesce(f.value #>> '{}', ''))) = 0)
$$;

-- --- Folders, lists, tags ------------------------------------------------------------------

create or replace function sync.apply_folder_change(change jsonb)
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
    if not v_fields ? 'name' then
      raise exception 'a new folder needs a name' using errcode = '22023';
    end if;
    insert into public.folders (id, owner_id, name, deleted_at, field_edited_at, field_source)
    values (
      v_id, auth.uid(),
      coalesce(nullif(sync.trim_name(v_fields ->> 'name'), ''), 'Untitled'),
      (v_fields ->> 'deleted_at')::timestamptz,
      sync.stamp(v_fields, v_at), sync.stamp(v_fields, v_src)
    );
    return v_id;
  end if;

  v_apply := sync.winning_fields(change, v_stamps, v_sources);
  if v_apply <> '{}' then
    update public.folders f set
      name       = case when v_apply ? 'name' then sync.trim_name(v_apply ->> 'name') else f.name end,
      deleted_at = case when v_apply ? 'deleted_at' then (v_apply ->> 'deleted_at')::timestamptz else f.deleted_at end,
      field_edited_at = f.field_edited_at || sync.stamp(v_apply, v_at),
      field_source    = f.field_source || sync.stamp(v_apply, v_src)
    where f.id = v_id;
  end if;
  return v_id;
end;
$$;

create or replace function sync.apply_list_change(change jsonb)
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
    if not v_fields ? 'name' then
      raise exception 'a new list needs a name' using errcode = '22023';
    end if;
    insert into public.lists (id, owner_id, folder_id, name, colour, deleted_at, field_edited_at, field_source)
    values (
      v_id, auth.uid(),
      sync.uuid_or_null(v_fields ->> 'folder_id'),
      coalesce(nullif(sync.trim_name(v_fields ->> 'name'), ''), 'Untitled'),
      v_fields ->> 'colour',
      (v_fields ->> 'deleted_at')::timestamptz,
      sync.stamp(v_fields, v_at), sync.stamp(v_fields, v_src)
    );
    return v_id;
  end if;

  v_apply := sync.winning_fields(change, v_stamps, v_sources);
  if v_apply <> '{}' then
    update public.lists l set
      name       = case when v_apply ? 'name' then sync.trim_name(v_apply ->> 'name') else l.name end,
      folder_id  = case when v_apply ? 'folder_id' then sync.uuid_or_null(v_apply ->> 'folder_id') else l.folder_id end,
      colour     = case when v_apply ? 'colour' then v_apply ->> 'colour' else l.colour end,
      deleted_at = case when v_apply ? 'deleted_at' then (v_apply ->> 'deleted_at')::timestamptz else l.deleted_at end,
      field_edited_at = l.field_edited_at || sync.stamp(v_apply, v_at),
      field_source    = l.field_source || sync.stamp(v_apply, v_src)
    where l.id = v_id;
  end if;
  return v_id;
end;
$$;

create or replace function sync.apply_tag_change(change jsonb)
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
    if not v_fields ? 'name' then
      raise exception 'a new tag needs a name' using errcode = '22023';
    end if;
    insert into public.tags (id, owner_id, name, colour, deleted_at, field_edited_at, field_source)
    values (
      v_id, auth.uid(),
      coalesce(nullif(sync.trim_name(v_fields ->> 'name'), ''), 'Untitled'),
      v_fields ->> 'colour',
      (v_fields ->> 'deleted_at')::timestamptz,
      sync.stamp(v_fields, v_at), sync.stamp(v_fields, v_src)
    );
    return v_id;
  end if;

  v_apply := sync.winning_fields(change, v_stamps, v_sources);
  if v_apply <> '{}' then
    update public.tags l set
      name       = case when v_apply ? 'name' then sync.trim_name(v_apply ->> 'name') else l.name end,
      colour     = case when v_apply ? 'colour' then v_apply ->> 'colour' else l.colour end,
      deleted_at = case when v_apply ? 'deleted_at' then (v_apply ->> 'deleted_at')::timestamptz else l.deleted_at end,
      field_edited_at = l.field_edited_at || sync.stamp(v_apply, v_at),
      field_source    = l.field_source || sync.stamp(v_apply, v_src)
    where l.id = v_id;
  end if;
  return v_id;
end;
$$;

-- --- Tasks -------------------------------------------------------------------------------

create or replace function sync.apply_task_change(change jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  allowed constant text[] := array[
    'title', 'raw_input', 'due_date', 'due_time', 'important', 'urgent',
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
    insert into public.tasks (
      id, owner_id, title, raw_input, due_date, due_time, important, urgent,
      start_date, start_time, duration_minutes, list_id, tag_ids, parent_id, checklist,
      completed_at, deleted_at, captured_at, field_edited_at, field_source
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
      important    = case when v_apply ? 'important' then (v_apply ->> 'important')::boolean else t.important end,
      urgent       = case when v_apply ? 'urgent' then (v_apply ->> 'urgent')::boolean else t.urgent end,
      start_date   = case when v_apply ? 'start_date' then (v_apply ->> 'start_date')::date else t.start_date end,
      start_time   = case
                       when (case when v_apply ? 'start_date' then (v_apply ->> 'start_date')::date else t.start_date end) is null then null
                       when v_apply ? 'start_time' then (v_apply ->> 'start_time')::time
                       else t.start_time
                     end,
      -- Whole positive minutes; anything else means none (normalised, never rejected).
      duration_minutes = case when v_apply ? 'duration_minutes' then sync.duration(v_apply -> 'duration_minutes') else t.duration_minutes end,
      list_id      = case when v_apply ? 'list_id' then sync.uuid_or_null(v_apply ->> 'list_id') else t.list_id end,
      tag_ids      = case when v_apply ? 'tag_ids' then sync.uuid_set(v_apply -> 'tag_ids') else t.tag_ids end,
      parent_id    = case when v_apply ? 'parent_id' then nullif(sync.uuid_or_null(v_apply ->> 'parent_id'), v_id) else t.parent_id end,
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

revoke execute on function sync.trim_name(text) from public, anon, service_role;
revoke execute on function sync.uuid_or_null(text) from public, anon, service_role;
revoke execute on function sync.duration(jsonb) from public, anon, service_role;
grant execute on function sync.trim_name(text) to authenticated;
grant execute on function sync.uuid_or_null(text) to authenticated;
grant execute on function sync.duration(jsonb) to authenticated;
