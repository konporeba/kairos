-- S-04 phase 1: the AI change log, keywords, and the merge rules AI sorting obeys.
-- Not destructive: adds a column, two tables and functions.
--
-- * tasks.keywords: free-text keywords (written by the AI, editable by the owner), a set of
--   trimmed strings, compared without case.
-- * ai_changes: one row per field the AI changed (kind 'applied', with before/after, so it can
--   be undone) or proposes (kind 'suggested', waiting for one tap). Rows are written only by
--   public.apply_ai_sort (service role); the owner changes only their status, through
--   apply_changes, like any synced field.
-- * ai_thresholds: per field group, the confidence at which the AI applies on its own
--   (auto_at) or suggests (suggest_at). Written by the server only.
-- * Title rule (owner decision): an AI change may correct a title the owner typed, but only
--   while it is exactly as captured (its stamp equals captured_at's). Once the owner edits the
--   title, the AI never touches it again.
-- * Review finding F5: an AI change never empties a date whose time the owner set (that would
--   wipe the owner's time with it).

-- --- Keywords ----------------------------------------------------------------------------

alter table public.tasks add column keywords text[] not null default '{}';
comment on column public.tasks.keywords is 'Keywords for search and sorting: trimmed, non-empty, unique ignoring case.';

-- A JSON array of strings as a keyword set: trimmed, blanks and non-strings dropped, unique
-- ignoring case (first spelling kept), in first-seen order. Anything else is the empty set.
create function sync.text_set(value jsonb)
returns text[]
language sql
immutable
set search_path = ''
as $$
  select coalesce(array_agg(s.v order by s.ord), '{}')
  from (
    select distinct on (lower(t.v)) t.v, t.ord
    from (
      select sync.trim_name(e.j #>> '{}') as v, e.ord
      from jsonb_array_elements(case when jsonb_typeof(value) = 'array' then value else '[]' end)
        with ordinality as e(j, ord)
      where jsonb_typeof(e.j) = 'string'
    ) t
    where length(t.v) > 0
    order by lower(t.v), t.ord
  ) s
$$;

-- --- AI change log -----------------------------------------------------------------------

create table public.ai_changes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  entity text not null default 'task' check (entity = 'task'),
  row_id uuid not null references public.tasks (id) on delete cascade,
  field text not null,
  before jsonb,
  after jsonb,
  confidence numeric check (confidence is null or confidence between 0 and 1),
  model text,
  kind text not null check (kind in ('applied', 'suggested')),
  status text not null default 'active',
  batch_id uuid,
  field_edited_at jsonb not null default '{}',
  field_source jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- An applied change is undone or not; a suggestion is accepted, dismissed or replaced by a newer one.
  constraint ai_changes_status_check check (
    (kind = 'applied' and status in ('active', 'undone'))
    or (kind = 'suggested' and status in ('active', 'accepted', 'dismissed', 'superseded'))
  )
);

comment on table public.ai_changes is 'Every field the AI changed or proposes, with before/after values, for review and undo (FR-007, FR-008).';

create index ai_changes_owner_updated_at_idx on public.ai_changes (owner_id, updated_at);
create index ai_changes_row_id_idx on public.ai_changes (row_id);

create trigger ai_changes_set_updated_at before update on public.ai_changes
  for each row execute function public.set_updated_at();

alter table public.ai_changes enable row level security;

create policy "owner can read own ai changes" on public.ai_changes for select to authenticated
  using (owner_id = (select auth.uid()));
create policy "owner can update own ai changes" on public.ai_changes for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

-- The owner reads the log and changes only a row's status (with its stamps); rows are written
-- by apply_ai_sort alone. No delete: the log is the record of what the AI did.
revoke all on public.ai_changes from anon, authenticated;
grant select on public.ai_changes to authenticated;
grant update (status, field_edited_at, field_source) on public.ai_changes to authenticated;

-- --- Confidence thresholds ---------------------------------------------------------------

create table public.ai_thresholds (
  owner_id uuid not null references auth.users (id) on delete cascade,
  field_group text not null check (field_group in ('list', 'tags', 'important', 'urgent', 'title', 'keywords')),
  auto_at numeric not null default 0.90 check (auto_at between 0 and 1),
  suggest_at numeric not null default 0.67 check (suggest_at between 0 and 1),
  updated_at timestamptz not null default now(),
  primary key (owner_id, field_group)
);

comment on table public.ai_thresholds is 'Per field group: confidence at which the AI applies alone (auto_at) or suggests (suggest_at). Server-written.';

create trigger ai_thresholds_set_updated_at before update on public.ai_thresholds
  for each row execute function public.set_updated_at();

alter table public.ai_thresholds enable row level security;

create policy "owner can read own ai thresholds" on public.ai_thresholds for select to authenticated
  using (owner_id = (select auth.uid()));

revoke all on public.ai_thresholds from anon, authenticated;
grant select on public.ai_thresholds to authenticated;

-- --- Owner changes to the log (status only) ----------------------------------------------

create function sync.apply_ai_change_change(change jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid := (change ->> 'row_id')::uuid;
  v_at jsonb := to_jsonb((change ->> 'edited_at')::timestamptz);
  v_src jsonb := to_jsonb(coalesce(change ->> 'source', 'owner'));
  v_stamps jsonb;
  v_sources jsonb;
  v_apply jsonb;
begin
  perform sync.check_change(change, array['status'], 'AI change');

  select a.field_edited_at, a.field_source into v_stamps, v_sources
  from public.ai_changes a where a.id = v_id for update;

  if not found then
    raise exception 'unknown AI change: %', v_id using errcode = '22023';
  end if;

  v_apply := sync.winning_fields(change, v_stamps, v_sources);
  if v_apply <> '{}' then
    update public.ai_changes a set
      status = v_apply ->> 'status',
      field_edited_at = a.field_edited_at || sync.stamp(v_apply, v_at),
      field_source    = a.field_source || sync.stamp(v_apply, v_src)
    where a.id = v_id;
  end if;
  return v_id;
end;
$$;

-- --- Tasks: keywords, title rule, F5 ------------------------------------------------------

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
    'keywords', 'completed_at', 'deleted_at', 'captured_at'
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
      sync.text_set(v_fields -> 'keywords'),
      (v_fields ->> 'completed_at')::timestamptz,
      (v_fields ->> 'deleted_at')::timestamptz,
      (v_fields ->> 'captured_at')::timestamptz,
      (select coalesce(jsonb_object_agg(k, to_jsonb(v_edited_at)), '{}') from jsonb_object_keys(v_fields) as k),
      (select coalesce(jsonb_object_agg(k, to_jsonb(v_source)), '{}') from jsonb_object_keys(v_fields) as k)
    );
    return v_id;
  end if;

  for v_key in select jsonb_object_keys(v_fields) loop
    -- Later edit wins; equal stamp is a replay (no-op); the AI never overwrites the owner,
    -- except a title still exactly as captured (the AI may correct it once; see header).
    if (v_stamps ->> v_key is null or v_edited_at > (v_stamps ->> v_key)::timestamptz)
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
      field_edited_at = t.field_edited_at
        || (select jsonb_object_agg(k, to_jsonb(v_edited_at)) from jsonb_object_keys(v_apply) as k),
      field_source = t.field_source
        || (select jsonb_object_agg(k, to_jsonb(v_source)) from jsonb_object_keys(v_apply) as k)
    where t.id = v_id;
  end if;
  return v_id;
end;
$$;

-- --- The sync entry point, now with AI log status changes --------------------------------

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
  v_ai_ids uuid[] := '{}';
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
      when 'ai_change' then v_ai_ids := v_ai_ids || sync.apply_ai_change_change(change);
      else
        raise exception 'unknown entity: %', coalesce(change ->> 'entity', '(none)') using errcode = '22023';
    end case;
  end loop;

  return jsonb_build_object(
    'task', coalesce((select jsonb_agg(to_jsonb(t)) from public.tasks t where t.id = any (v_task_ids)), '[]'),
    'folder', coalesce((select jsonb_agg(to_jsonb(f)) from public.folders f where f.id = any (v_folder_ids)), '[]'),
    'list', coalesce((select jsonb_agg(to_jsonb(l)) from public.lists l where l.id = any (v_list_ids)), '[]'),
    'tag', coalesce((select jsonb_agg(to_jsonb(g)) from public.tags g where g.id = any (v_tag_ids)), '[]'),
    'ai_change', coalesce((select jsonb_agg(to_jsonb(a)) from public.ai_changes a where a.id = any (v_ai_ids)), '[]')
  );
end;
$$;

-- --- AI writes (server only) -------------------------------------------------------------

-- Applies the AI's decisions for one task and logs them, in one transaction, so a field never
-- changes without its log row. `decisions`: [{field, value, confidence, model, kind}], kind
-- 'applied' (merged as an 'ai' change: the owner's fields stay, see apply_task_change) or
-- 'suggested' (logged only; replaces an older open suggestion for the same field). Returns the
-- log rows written: only fields that actually changed, and no suggestion for a field the
-- owner set or that already has the suggested value.
create function public.apply_ai_sort(p_owner uuid, p_task uuid, p_decisions jsonb, p_batch uuid default null)
returns setof public.ai_changes
language plpgsql
security definer
set search_path = ''
as $$
declare
  ai_fields constant text[] := array['title', 'list_id', 'tag_ids', 'important', 'urgent', 'keywords'];
  v_batch uuid := coalesce(p_batch, gen_random_uuid());
  v_before jsonb;
  v_after jsonb;
  v_at timestamptz;
  v_applied jsonb := '{}';
  d jsonb;
  v_field text;
begin
  if p_decisions is null or jsonb_typeof(p_decisions) <> 'array' then
    raise exception 'decisions must be a JSON array' using errcode = '22023';
  end if;

  select to_jsonb(t) into v_before
  from public.tasks t
  where t.id = p_task and t.owner_id = p_owner and t.deleted_at is null
  for update;
  if not found then
    raise exception 'no such task for this owner: %', p_task using errcode = 'P0002';
  end if;

  for d in select value from jsonb_array_elements(p_decisions) loop
    v_field := d ->> 'field';
    if v_field is null or not v_field = any (ai_fields) then
      raise exception 'the AI may not set field: %', coalesce(v_field, '(none)') using errcode = '22023';
    end if;
    if coalesce(d ->> 'kind', '') not in ('applied', 'suggested') then
      raise exception 'unknown decision kind: %', coalesce(d ->> 'kind', '(none)') using errcode = '22023';
    end if;
    if d ->> 'kind' = 'applied' then
      v_applied := v_applied || jsonb_build_object(v_field, d -> 'value');
    end if;
  end loop;

  -- Stamp after every edit the task already has (a device clock may run ahead of the server's),
  -- so the AI's change is never ignored as older than the capture it corrects.
  select greatest(now(), coalesce(max(s.value::timestamptz), now()) + interval '1 millisecond')
  into v_at
  from jsonb_each_text(v_before -> 'field_edited_at') as s;

  if v_applied <> '{}' then
    perform sync.apply_task_change(jsonb_build_object(
      'row_id', p_task, 'edited_at', v_at, 'source', 'ai', 'fields', v_applied));
  end if;

  select to_jsonb(t) into v_after from public.tasks t where t.id = p_task;

  for d in select value from jsonb_array_elements(p_decisions) loop
    v_field := d ->> 'field';
    if d ->> 'kind' = 'applied' then
      if v_after -> 'field_source' ->> v_field = 'ai'
         and (v_after -> 'field_edited_at' ->> v_field)::timestamptz = v_at
         and v_before -> v_field is distinct from v_after -> v_field then
        return query
          insert into public.ai_changes (owner_id, row_id, field, before, after, confidence, model, kind, batch_id)
          values (p_owner, p_task, v_field, v_before -> v_field, v_after -> v_field,
                  (d ->> 'confidence')::numeric, d ->> 'model', 'applied', v_batch)
          returning *;
      end if;
    elsif coalesce(v_after -> 'field_source' ->> v_field, '') <> 'owner'
          and v_after -> v_field is distinct from d -> 'value' then
      update public.ai_changes a set
        status = 'superseded',
        field_edited_at = a.field_edited_at || jsonb_build_object('status', v_at),
        field_source = a.field_source || jsonb_build_object('status', 'ai')
      where a.row_id = p_task and a.field = v_field and a.kind = 'suggested' and a.status = 'active';
      return query
        insert into public.ai_changes (owner_id, row_id, field, before, after, confidence, model, kind, batch_id)
        values (p_owner, p_task, v_field, v_after -> v_field, d -> 'value',
                (d ->> 'confidence')::numeric, d ->> 'model', 'suggested', v_batch)
        returning *;
    end if;
  end loop;
end;
$$;

comment on function public.apply_ai_sort(uuid, uuid, jsonb, uuid) is
  'Server only (service role): applies and logs the AI''s decisions for one task. See migration 20261217090000.';

revoke execute on function sync.text_set(jsonb) from public, anon, service_role;
revoke execute on function sync.apply_ai_change_change(jsonb) from public, anon, service_role;
grant execute on function sync.text_set(jsonb) to authenticated;
grant execute on function sync.apply_ai_change_change(jsonb) to authenticated;

revoke execute on function public.apply_ai_sort(uuid, uuid, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.apply_ai_sort(uuid, uuid, jsonb, uuid) to service_role;
