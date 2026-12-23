-- S-16 phase 2: the owner merges a suggested duplicate (FR-006), and can undo it.
--
-- * public.merge_tasks(change): from an active 'merge' suggestion. The task captured first
--   stays; the other is merged into it and deleted, all in one transaction, as the owner's edits:
--   - the kept task's empty fields are filled from the other: due date (with its time), start
--     date (with its time), duration, list, importance, urgency, project, waiting-for (with its
--     follow-up) and the meeting it came from (with its quote). A field the kept task has is
--     never changed;
--   - the other's notes are appended under "Merged from “<title>”" (its title alone when it has
--     none), within the 20,000-character limit: the appended part is cut, never the kept text.
--     The kept notes are saved as a note version first;
--   - its checklist items whose text the kept task lacks are added;
--   - its live subtasks, attachments and logged time move to the kept task;
--   - it is deleted, with merged_into pointing at the kept task.
--   The suggestion is accepted; every other open merge suggestion on either task is closed.
-- * public.task_merges: one row per merge, with what it changed, so public.undo_merge can put
--   back exactly that, while nothing it touched was edited since (errcode 55000 otherwise).
-- * tasks.merged_into: set only here. Devices cannot set it: sync.apply_task_change takes only the
--   fields on its list.

alter table public.tasks add column merged_into uuid;
comment on column public.tasks.merged_into is
  'S-16: the task this one was merged into (it is deleted). Set by public.merge_tasks only.';

create table public.task_merges (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kept_id uuid not null references public.tasks (id) on delete cascade,
  merged_id uuid not null references public.tasks (id) on delete cascade,
  change_id uuid references public.ai_changes (id) on delete set null,
  moved jsonb not null,
  merged_at timestamptz not null default now(),
  undone_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.task_merges is
  'S-16: a merge of one task into another, with what it changed (moved), so it can be undone. Written by public.merge_tasks and public.undo_merge only.';

create index task_merges_owner_updated_at_idx on public.task_merges (owner_id, updated_at);
create index task_merges_kept_idx on public.task_merges (kept_id);
create index task_merges_merged_idx on public.task_merges (merged_id);

create trigger task_merges_set_updated_at before update on public.task_merges
  for each row execute function public.set_updated_at();

alter table public.task_merges enable row level security;
create policy "owner can read own task merges" on public.task_merges
  for select to authenticated using (owner_id = (select auth.uid()));
create policy "no tool tokens" on public.task_merges as restrictive to authenticated
  using (not (select sync.is_tool_token())) with check (not (select sync.is_tool_token()));
revoke all on public.task_merges from anon;
revoke insert, update, delete on public.task_merges from authenticated;

-- The kept task's fields a merge may fill, in groups: the first of a group decides (the kept
-- task's must be empty, the other's set) and the rest come with it.
create function sync.merge_fill_groups()
returns text[][]
language sql
immutable
set search_path = ''
as $$
  select array[
    ['due_date', 'due_time'],
    ['start_date', 'start_time'],
    ['duration_minutes', null],
    ['list_id', null],
    ['important', null],
    ['urgent', null],
    ['project_id', null],
    ['waiting_for', 'follow_up_on'],
    ['meeting_note_id', 'source_quote']
  ]::text[][];
$$;

revoke execute on function sync.merge_fill_groups() from public, anon, authenticated;

create function public.merge_tasks(p_change uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := auth.uid();
  v_change public.ai_changes;
  v_a public.tasks;
  v_b public.tasks;
  v_kept public.tasks;
  v_merged public.tasks;
  v_kept_json jsonb;
  v_merged_json jsonb;
  v_patch jsonb := '{}';
  v_fields jsonb := '{}';
  v_stamps jsonb;
  v_sources jsonb;
  v_now timestamptz := now();
  v_append text;
  v_notes text;
  v_added jsonb;
  v_subtasks uuid[];
  v_attachments uuid[];
  v_entries uuid[];
  v_new public.tasks;
  v_col text;
  v_merge_id uuid;
  groups constant text[][] := sync.merge_fill_groups();
  i int;
  j int;
begin
  if v_owner is null or sync.is_tool_token() then
    raise exception 'only the owner merges tasks' using errcode = '42501';
  end if;

  select * into v_change from public.ai_changes a
  where a.id = p_change and a.owner_id = v_owner and a.field = 'merge' and a.kind = 'suggested'
  for update;
  if not found then
    raise exception 'no such merge suggestion' using errcode = 'P0002';
  end if;
  if v_change.status <> 'active' then
    raise exception 'This suggestion is no longer open' using errcode = '55000';
  end if;

  -- Both rows locked in id order, so two merges of one pair never deadlock.
  perform 1 from public.tasks t
  where t.id in (v_change.row_id, (v_change.after ->> 'into')::uuid) and t.owner_id = v_owner
  order by t.id for update;
  select * into v_a from public.tasks t where t.id = v_change.row_id and t.owner_id = v_owner;
  select * into v_b from public.tasks t where t.id = (v_change.after ->> 'into')::uuid and t.owner_id = v_owner;
  if v_a.id is null or v_b.id is null
     or v_a.completed_at is not null or v_a.deleted_at is not null or v_a.parent_id is not null
     or v_b.completed_at is not null or v_b.deleted_at is not null or v_b.parent_id is not null then
    raise exception 'Both tasks must still be open' using errcode = '55000';
  end if;

  -- The task captured first stays, whichever one the suggestion sits on.
  if (v_a.captured_at, v_a.id) < (v_b.captured_at, v_b.id) then
    v_kept := v_a; v_merged := v_b;
  else
    v_kept := v_b; v_merged := v_a;
  end if;
  v_kept_json := to_jsonb(v_kept);
  v_merged_json := to_jsonb(v_merged);
  v_stamps := v_kept.field_edited_at;
  v_sources := v_kept.field_source;

  -- Empty fields of the kept task, filled from the other.
  for i in 1 .. array_length(groups, 1) loop
    if v_kept_json -> groups[i][1] = 'null'::jsonb and v_merged_json -> groups[i][1] <> 'null'::jsonb then
      for j in 1 .. 2 loop
        v_col := groups[i][j];
        continue when v_col is null;
        v_fields := v_fields || jsonb_build_object(v_col, jsonb_build_object(
          'value', v_kept_json -> v_col, 'stamp', v_stamps -> v_col, 'source', v_sources -> v_col));
        v_patch := v_patch || jsonb_build_object(v_col, v_merged_json -> v_col);
        v_stamps := v_stamps || jsonb_build_object(v_col, to_jsonb(v_now));
        v_sources := v_sources || jsonb_build_object(v_col, 'owner');
      end loop;
    end if;
  end loop;

  -- Notes: the other's appended under its title, cut to the limit (never the kept text).
  v_append := 'Merged from “' || v_merged.title || '”'
    || case when btrim(v_merged.notes) <> '' then E':\n' || v_merged.notes else '' end;
  v_notes := left(case when v_kept.notes = '' then v_append else v_kept.notes || E'\n\n' || v_append end, 20000);
  perform sync.save_note_version(v_kept.id, v_kept.notes, 'replaced');
  v_patch := v_patch || jsonb_build_object('notes', v_notes);
  v_stamps := v_stamps || jsonb_build_object('notes', to_jsonb(v_now));
  v_sources := v_sources || jsonb_build_object('notes', 'owner');

  -- Checklist: the other's items whose text the kept task lacks, in their order.
  select coalesce(jsonb_agg(e.item order by e.ord), '[]') into v_added
  from jsonb_array_elements(v_merged.checklist) with ordinality e(item, ord)
  where not exists (
    select 1 from jsonb_array_elements(v_kept.checklist) k(item)
    where lower(btrim(k.item ->> 'text')) = lower(btrim(e.item ->> 'text'))
  );
  if jsonb_array_length(v_added) > 0 then
    v_patch := v_patch || jsonb_build_object('checklist', v_kept.checklist || v_added);
    v_stamps := v_stamps || jsonb_build_object('checklist', to_jsonb(v_now));
    v_sources := v_sources || jsonb_build_object('checklist', 'owner');
  end if;

  v_new := jsonb_populate_record(v_kept, v_kept_json || v_patch);
  update public.tasks t set
    due_date = v_new.due_date, due_time = v_new.due_time,
    start_date = v_new.start_date, start_time = v_new.start_time,
    duration_minutes = v_new.duration_minutes,
    list_id = v_new.list_id, important = v_new.important, urgent = v_new.urgent,
    project_id = v_new.project_id,
    waiting_for = v_new.waiting_for, follow_up_on = v_new.follow_up_on,
    meeting_note_id = v_new.meeting_note_id, source_quote = v_new.source_quote,
    notes = v_new.notes, checklist = v_new.checklist,
    has_time = t.has_time or v_merged.has_time,
    field_edited_at = v_stamps, field_source = v_sources
  where t.id = v_kept.id;

  -- Subtasks, attachments and logged time move, stamped so a stale device edit cannot move them back.
  with moved as (
    update public.tasks s set
      parent_id = v_kept.id,
      field_edited_at = s.field_edited_at || jsonb_build_object('parent_id', to_jsonb(v_now))
    where s.parent_id = v_merged.id and s.owner_id = v_owner and s.deleted_at is null
    returning s.id
  ) select coalesce(array_agg(id), '{}') into v_subtasks from moved;
  with moved as (
    update public.task_attachments a set
      task_id = v_kept.id,
      field_edited_at = a.field_edited_at || jsonb_build_object('task_id', to_jsonb(v_now))
    where a.task_id = v_merged.id and a.owner_id = v_owner and a.removed_at is null
    returning a.id
  ) select coalesce(array_agg(id), '{}') into v_attachments from moved;
  with moved as (
    update public.time_entries e set
      task_id = v_kept.id,
      field_edited_at = e.field_edited_at || jsonb_build_object('task_id', to_jsonb(v_now))
    where e.task_id = v_merged.id and e.owner_id = v_owner
    returning e.id
  ) select coalesce(array_agg(id), '{}') into v_entries from moved;

  update public.tasks t set
    deleted_at = v_now,
    merged_into = v_kept.id,
    field_edited_at = t.field_edited_at || jsonb_build_object('deleted_at', to_jsonb(v_now)),
    field_source = t.field_source || jsonb_build_object('deleted_at', 'owner')
  where t.id = v_merged.id;

  update public.ai_changes a set status = 'accepted' where a.id = p_change;
  update public.ai_changes a set status = 'superseded'
  where a.owner_id = v_owner and a.field = 'merge' and a.kind = 'suggested' and a.status = 'active'
    and (a.row_id in (v_kept.id, v_merged.id) or a.after ->> 'into' in (v_kept.id::text, v_merged.id::text));

  insert into public.task_merges (owner_id, kept_id, merged_id, change_id, merged_at, moved)
  values (v_owner, v_kept.id, v_merged.id, p_change, v_now, jsonb_build_object(
    'fields', v_fields,
    'notes', jsonb_build_object('value', v_kept.notes, 'stamp', v_kept.field_edited_at -> 'notes', 'source', v_kept.field_source -> 'notes'),
    'checklist', case when jsonb_array_length(v_added) > 0
                      then jsonb_build_object('value', v_kept.checklist, 'stamp', v_kept.field_edited_at -> 'checklist',
                                              'source', v_kept.field_source -> 'checklist')
                 end,
    'has_time', v_kept.has_time,
    'merged_deleted', jsonb_build_object('stamp', v_merged.field_edited_at -> 'deleted_at', 'source', v_merged.field_source -> 'deleted_at'),
    'subtasks', to_jsonb(v_subtasks),
    'attachments', to_jsonb(v_attachments),
    'time_entries', to_jsonb(v_entries)
  ))
  returning id into v_merge_id;

  return jsonb_build_object('merge_id', v_merge_id, 'kept_id', v_kept.id, 'merged_id', v_merged.id);
end;
$$;

comment on function public.merge_tasks(uuid) is
  'S-16: merges a suggested duplicate into the task captured first, as the owner. Returns {merge_id, kept_id, merged_id}.';
revoke execute on function public.merge_tasks(uuid) from public, anon;
grant execute on function public.merge_tasks(uuid) to authenticated;

-- Restores one jsonb key of a stamp or source map: back to its value before, or gone.
create function sync.merge_restore_key(p_map jsonb, p_key text, p_before jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case when p_before is null or p_before = 'null'::jsonb then p_map - p_key
              else p_map || jsonb_build_object(p_key, p_before) end;
$$;

revoke execute on function sync.merge_restore_key(jsonb, text, jsonb) from public, anon, authenticated;

create function public.undo_merge(p_merge uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := auth.uid();
  v_merge public.task_merges;
  v_kept public.tasks;
  v_merged public.tasks;
  v_moved jsonb;
  v_kept_json jsonb;
  v_restore jsonb := '{}';
  v_stamps jsonb;
  v_sources jsonb;
  v_new public.tasks;
  v_col text;
  v_before jsonb;
  v_ids uuid[];
  v_now timestamptz := now();
begin
  if v_owner is null or sync.is_tool_token() then
    raise exception 'only the owner undoes a merge' using errcode = '42501';
  end if;

  select * into v_merge from public.task_merges m where m.id = p_merge and m.owner_id = v_owner for update;
  if not found then
    raise exception 'no such merge' using errcode = 'P0002';
  end if;
  if v_merge.undone_at is not null then
    raise exception 'Already undone' using errcode = '55000';
  end if;
  v_moved := v_merge.moved;

  perform 1 from public.tasks t where t.id in (v_merge.kept_id, v_merge.merged_id) order by t.id for update;
  select * into v_kept from public.tasks t where t.id = v_merge.kept_id;
  select * into v_merged from public.tasks t where t.id = v_merge.merged_id;

  -- Safe only while nothing the merge touched changed since.
  if v_kept.deleted_at is not null
     or v_merged.deleted_at is distinct from v_merge.merged_at
     or v_merged.merged_into is distinct from v_kept.id
     or exists (select 1 from jsonb_each_text(v_merged.field_edited_at) s where s.value::timestamptz > v_merge.merged_at)
     or exists (select 1 from jsonb_object_keys(v_moved -> 'fields') k
                where (v_kept.field_edited_at ->> k)::timestamptz > v_merge.merged_at)
     or (v_kept.field_edited_at ->> 'notes')::timestamptz > v_merge.merged_at
     or (v_moved -> 'checklist' <> 'null'::jsonb
         and (v_kept.field_edited_at ->> 'checklist')::timestamptz > v_merge.merged_at) then
    raise exception 'Changed since the merge' using errcode = '55000';
  end if;
  select array_agg(x::uuid) into v_ids from jsonb_array_elements_text(v_moved -> 'subtasks') x;
  if coalesce(cardinality(v_ids), 0) <> (select count(*) from public.tasks s
      where s.id = any (v_ids) and s.parent_id = v_kept.id and s.deleted_at is null) then
    raise exception 'Changed since the merge' using errcode = '55000';
  end if;
  select array_agg(x::uuid) into v_ids from jsonb_array_elements_text(v_moved -> 'attachments') x;
  if coalesce(cardinality(v_ids), 0) <> (select count(*) from public.task_attachments a
      where a.id = any (v_ids) and a.task_id = v_kept.id and a.removed_at is null) then
    raise exception 'Changed since the merge' using errcode = '55000';
  end if;
  select array_agg(x::uuid) into v_ids from jsonb_array_elements_text(v_moved -> 'time_entries') x;
  if coalesce(cardinality(v_ids), 0) <> (select count(*) from public.time_entries e
      where e.id = any (v_ids) and e.task_id = v_kept.id) then
    raise exception 'Changed since the merge' using errcode = '55000';
  end if;

  -- The kept task's filled fields, notes and checklist go back; their stamps move on to now so a
  -- stale device edit cannot undo the undo, and their sources go back to what they were.
  v_kept_json := to_jsonb(v_kept);
  v_stamps := v_kept.field_edited_at;
  v_sources := v_kept.field_source;
  for v_col, v_before in select k, v from jsonb_each(v_moved -> 'fields') f(k, v) loop
    v_restore := v_restore || jsonb_build_object(v_col, v_before -> 'value');
    v_stamps := v_stamps || jsonb_build_object(v_col, to_jsonb(v_now));
    v_sources := sync.merge_restore_key(v_sources, v_col, v_before -> 'source');
  end loop;
  perform sync.save_note_version(v_kept.id, v_kept.notes, 'replaced');
  v_restore := v_restore || jsonb_build_object('notes', v_moved -> 'notes' -> 'value');
  v_stamps := v_stamps || jsonb_build_object('notes', to_jsonb(v_now));
  v_sources := sync.merge_restore_key(v_sources, 'notes', v_moved -> 'notes' -> 'source');
  if v_moved -> 'checklist' <> 'null'::jsonb then
    v_restore := v_restore || jsonb_build_object('checklist', v_moved -> 'checklist' -> 'value');
    v_stamps := v_stamps || jsonb_build_object('checklist', to_jsonb(v_now));
    v_sources := sync.merge_restore_key(v_sources, 'checklist', v_moved -> 'checklist' -> 'source');
  end if;

  v_new := jsonb_populate_record(v_kept, v_kept_json || v_restore);
  update public.tasks t set
    due_date = v_new.due_date, due_time = v_new.due_time,
    start_date = v_new.start_date, start_time = v_new.start_time,
    duration_minutes = v_new.duration_minutes,
    list_id = v_new.list_id, important = v_new.important, urgent = v_new.urgent,
    project_id = v_new.project_id,
    waiting_for = v_new.waiting_for, follow_up_on = v_new.follow_up_on,
    meeting_note_id = v_new.meeting_note_id, source_quote = v_new.source_quote,
    notes = v_new.notes, checklist = v_new.checklist,
    -- Time logged on the kept task after the merge keeps its flag on.
    has_time = (v_moved ->> 'has_time')::boolean or exists (
      select 1 from public.time_entries e
      where e.task_id = v_kept.id
        and e.id not in (select x::uuid from jsonb_array_elements_text(v_moved -> 'time_entries') x)),
    field_edited_at = v_stamps, field_source = v_sources
  where t.id = v_kept.id;

  update public.tasks s set
    parent_id = v_merged.id,
    field_edited_at = s.field_edited_at || jsonb_build_object('parent_id', to_jsonb(v_now))
  where s.id in (select x::uuid from jsonb_array_elements_text(v_moved -> 'subtasks') x);
  update public.task_attachments a set
    task_id = v_merged.id,
    field_edited_at = a.field_edited_at || jsonb_build_object('task_id', to_jsonb(v_now))
  where a.id in (select x::uuid from jsonb_array_elements_text(v_moved -> 'attachments') x);
  update public.time_entries e set
    task_id = v_merged.id,
    field_edited_at = e.field_edited_at || jsonb_build_object('task_id', to_jsonb(v_now))
  where e.id in (select x::uuid from jsonb_array_elements_text(v_moved -> 'time_entries') x);

  update public.tasks t set
    deleted_at = null,
    merged_into = null,
    field_edited_at = t.field_edited_at || jsonb_build_object('deleted_at', to_jsonb(v_now)),
    field_source = sync.merge_restore_key(t.field_source, 'deleted_at', v_moved -> 'merged_deleted' -> 'source')
  where t.id = v_merged.id;

  update public.task_merges m set undone_at = v_now where m.id = p_merge;
  return jsonb_build_object('merge_id', p_merge, 'kept_id', v_kept.id, 'merged_id', v_merged.id);
end;
$$;

comment on function public.undo_merge(uuid) is
  'S-16: undoes a merge while nothing it touched changed since (55000 otherwise). The suggestion stays accepted.';
revoke execute on function public.undo_merge(uuid) from public, anon;
grant execute on function public.undo_merge(uuid) to authenticated;
