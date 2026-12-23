-- S-14 phase 1: a photo reading written onto its task as the app's AI, in one batch logged in
-- ai_changes (batch_id = the reading's id) and undoable from AI activity. Not destructive: adds
-- one function and redefines public.claim_ai_sort from 20261219120000_ai_sort_review_fixes.sql.
--
-- * Title: only for a new photo capture (mode new), and only while the title is exactly as
--   captured (equal to raw_input, never edited by the owner since the capture: the rule of
--   titleUntouched in ai-sort/sort.ts). Through sync.apply_task_change with source ai.
-- * Dates: due date (with its time), start date, each only when empty and not the owner's.
--   Through sync.apply_task_change with source ai, after those checks.
-- * Notes: the one place the app's AI writes notes (F8, 20270117130000). The reading's details
--   are appended after the notes, a blank line between, capped at 20,000 characters by cutting
--   the details, never the owner's text. The text replaced is kept as a note version. Skipped
--   when the owner edited the notes since the reading was claimed.
-- * Subtasks: further items, at most 10 of at most 200 characters, as in save_breakdown (ai
--   stamps, one 'created' row each, saved as already sorted); an item whose title matches a live
--   subtask (case ignored) is skipped.
-- * Keep?: a 'keep' suggestion, as import_meeting_tasks makes, when the AI was unsure (mode new).
-- * Values that cannot be written are skipped and listed; nothing is refused partway.
-- * claim_ai_sort: a photo capture waits for its reading (done or failed), for at most 1 day
--   after its capture, so the reading can still set the title as captured; read-photo then sorts.

create function public.apply_photo_reading(p_reading uuid, p_reading_json jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reading public.photo_readings;
  v_task public.tasks;
  v_before jsonb;
  v_after jsonb;
  v_model text;
  v_title text;
  v_details text;
  v_due date;
  v_due_time text;
  v_start date;
  v_confident boolean;
  v_at timestamptz;
  v_since timestamptz;
  v_fields jsonb := '{}';
  v_applied text[] := '{}';
  v_skipped text[] := '{}';
  v_field text;
  v_old_notes text;
  v_new_notes text;
  v_room integer;
  v_parent uuid;
  v_list uuid;
  v_item jsonb;
  v_item_title text;
  v_seen text[];
  v_id uuid;
  v_sub_at timestamptz;
  v_sub_fields text[];
  v_n integer := 0;
begin
  if p_reading_json is null or jsonb_typeof(p_reading_json) <> 'object' then
    raise exception 'a reading must be a JSON object' using errcode = '22023';
  end if;

  select * into v_reading from public.photo_readings r where r.id = p_reading for update;
  if not found then
    raise exception 'no such photo reading: %', p_reading using errcode = 'P0002';
  end if;
  if v_reading.status <> 'running' then
    raise exception 'the photo reading is not running' using errcode = '55000';
  end if;
  -- Applied once: a call that applied but never finished (and was claimed again) adds nothing more.
  if exists (select 1 from public.ai_changes a where a.batch_id = p_reading and a.owner_id = v_reading.owner_id) then
    return jsonb_build_object('batch_id', p_reading, 'applied', '[]'::jsonb, 'subtasks', 0,
                              'skipped', '[]'::jsonb, 'already_applied', true);
  end if;

  select * into v_task from public.tasks t
  where t.id = v_reading.task_id and t.owner_id = v_reading.owner_id and t.deleted_at is null
  for update;
  if not found then
    raise exception 'no such task for this reading' using errcode = 'P0002';
  end if;
  v_before := to_jsonb(v_task);

  -- The reading, cleaned (read-photo cleans it too; this is the last line).
  v_model := coalesce(left(nullif(btrim(coalesce(p_reading_json ->> 'model', '')), ''), 100), 'photo-reading');
  v_title := case when jsonb_typeof(p_reading_json -> 'title') = 'string'
                  then nullif(btrim(left(btrim(regexp_replace(p_reading_json ->> 'title', '\s+', ' ', 'g')), 200)), '') end;
  v_details := case when jsonb_typeof(p_reading_json -> 'details') = 'string'
                    then nullif(btrim(left(p_reading_json ->> 'details', 2000)), '') end;
  v_due := case when jsonb_typeof(p_reading_json -> 'due_date') = 'string' then sync.date_or_null(p_reading_json ->> 'due_date') end;
  v_due_time := case when jsonb_typeof(p_reading_json -> 'due_time') = 'string'
                          and p_reading_json ->> 'due_time' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
                     then p_reading_json ->> 'due_time' end;
  v_start := case when jsonb_typeof(p_reading_json -> 'start_date') = 'string' then sync.date_or_null(p_reading_json ->> 'start_date') end;
  v_confident := case when jsonb_typeof(p_reading_json -> 'confident') = 'boolean'
                      then (p_reading_json ->> 'confident')::boolean else true end;

  -- Stamp after every edit the task already has (as apply_ai_sort does), so a later owner edit
  -- still wins.
  select greatest(now(), coalesce(max(s.value::timestamptz), now()) + interval '1 millisecond')
  into v_at
  from jsonb_each_text(v_before -> 'field_edited_at') as s;

  -- Title: a new capture's, while exactly as captured.
  if v_title is not null then
    if v_reading.mode = 'new'
       and v_task.title = v_task.raw_input
       and (coalesce(v_task.field_source ->> 'title', '') <> 'owner'
            or (v_task.field_edited_at ->> 'title')::timestamptz
               is not distinct from (v_task.field_edited_at ->> 'captured_at')::timestamptz)
       and v_title is distinct from v_task.title then
      v_fields := v_fields || jsonb_build_object('title', v_title);
    else
      v_skipped := v_skipped || 'title'::text;
    end if;
  end if;

  -- Dates: only empty ones the owner has not set (an emptied date stamped owner stays empty).
  if v_due is not null then
    if v_task.due_date is null and coalesce(v_task.field_source ->> 'due_date', '') <> 'owner' then
      v_fields := v_fields || jsonb_build_object('due_date', v_due);
      if v_due_time is not null and coalesce(v_task.field_source ->> 'due_time', '') <> 'owner' then
        v_fields := v_fields || jsonb_build_object('due_time', v_due_time);
      end if;
    else
      v_skipped := v_skipped || 'due_date'::text;
    end if;
  end if;
  if v_start is not null then
    if v_task.start_date is null and coalesce(v_task.field_source ->> 'start_date', '') <> 'owner' then
      v_fields := v_fields || jsonb_build_object('start_date', v_start);
    else
      v_skipped := v_skipped || 'start_date'::text;
    end if;
  end if;

  if v_fields <> '{}' then
    perform sync.apply_task_change(jsonb_build_object(
      'row_id', v_task.id, 'edited_at', v_at, 'source', 'ai', 'fields', v_fields));
  end if;

  -- Notes: appended, never over a fresh owner edit.
  if v_details is not null then
    v_since := coalesce(v_reading.claimed_at, v_reading.created_at);
    v_old_notes := coalesce(v_task.notes, '');
    v_room := 20000 - char_length(v_old_notes) - case when v_old_notes = '' then 0 else 2 end;
    if coalesce(v_task.field_source ->> 'notes', '') = 'owner'
       and (v_task.field_edited_at ->> 'notes')::timestamptz > v_since then
      v_skipped := v_skipped || 'notes'::text;
    elsif v_room < 1 or position(v_details in v_old_notes) > 0 then
      v_skipped := v_skipped || 'notes'::text;
    else
      v_new_notes := case when v_old_notes = '' then '' else v_old_notes || E'\n\n' end || left(v_details, v_room);
      perform sync.save_note_version(v_task.id, v_old_notes, 'ai');
      update public.tasks t set
        notes = v_new_notes,
        field_edited_at = t.field_edited_at || jsonb_build_object('notes', v_at),
        field_source = t.field_source || jsonb_build_object('notes', 'ai')
      where t.id = v_task.id;
    end if;
  end if;

  -- Log what changed, field by field.
  select to_jsonb(t) into v_after from public.tasks t where t.id = v_task.id;
  foreach v_field in array array['title', 'due_date', 'due_time', 'start_date', 'notes'] loop
    if v_after -> 'field_source' ->> v_field = 'ai'
       and (v_after -> 'field_edited_at' ->> v_field)::timestamptz = v_at
       and v_before -> v_field is distinct from v_after -> v_field then
      insert into public.ai_changes (owner_id, row_id, field, before, after, model, kind, batch_id)
      values (v_reading.owner_id, v_task.id, v_field, v_before -> v_field, v_after -> v_field,
              v_model, 'applied', p_reading);
      v_applied := v_applied || v_field;
    elsif (v_fields ? v_field or (v_field = 'notes' and v_new_notes is not null))
          and not v_field = any (v_skipped) then
      v_skipped := v_skipped || v_field;
    end if;
  end loop;

  -- Subtasks: beside a subtask under its live parent, at top level when that parent is gone.
  if jsonb_typeof(p_reading_json -> 'items') = 'array' and jsonb_array_length(p_reading_json -> 'items') > 0 then
    if v_task.parent_id is null then
      v_parent := v_task.id;
    elsif exists (
      select 1 from public.tasks p where p.id = v_task.parent_id and p.owner_id = v_reading.owner_id and p.deleted_at is null
    ) then
      v_parent := v_task.parent_id;
    else
      v_parent := null;
    end if;
    if v_parent is null then
      v_list := v_task.list_id;
    else
      select t.list_id into v_list from public.tasks t where t.id = v_parent;
    end if;
    select coalesce(array_agg(lower(t.title)), '{}') into v_seen
    from public.tasks t
    where v_parent is not null and t.parent_id = v_parent and t.owner_id = v_reading.owner_id and t.deleted_at is null;

    for v_item in select e from jsonb_array_elements(p_reading_json -> 'items') as e loop
      exit when v_n >= 10;
      continue when jsonb_typeof(v_item) <> 'string';
      v_item_title := nullif(btrim(left(btrim(regexp_replace(v_item #>> '{}', '\s+', ' ', 'g')), 200)), '');
      continue when v_item_title is null;
      if lower(v_item_title) = any (v_seen) then
        v_skipped := v_skipped || 'subtask'::text;
        continue;
      end if;
      v_seen := v_seen || lower(v_item_title);
      v_sub_at := now() + make_interval(secs => v_n / 1000.0);
      v_id := gen_random_uuid();
      v_sub_fields := array['title', 'raw_input', 'captured_at']
        || case when v_parent is not null then array['parent_id'] else '{}'::text[] end
        || case when v_list is not null then array['list_id'] else '{}'::text[] end;
      insert into public.tasks (id, owner_id, title, raw_input, captured_at, parent_id, list_id, ai_sorted_at, field_edited_at, field_source)
      values (
        v_id, v_reading.owner_id, v_item_title, v_item_title, v_sub_at, v_parent, v_list, now(),
        (select jsonb_object_agg(f, to_jsonb(v_sub_at)) from unnest(v_sub_fields) f),
        (select jsonb_object_agg(f, '"ai"'::jsonb) from unnest(v_sub_fields) f)
      );
      insert into public.ai_changes (owner_id, row_id, field, before, after, model, kind, batch_id)
      values (v_reading.owner_id, v_id, 'created', null,
              jsonb_build_object('title', v_item_title, 'due_date', null, 'waiting_for', null),
              v_model, 'applied', p_reading);
      v_n := v_n + 1;
    end loop;
  end if;

  -- Keep?: a new capture the AI was unsure about.
  if not v_confident and v_reading.mode = 'new' and not exists (
    select 1 from public.ai_changes a
    where a.row_id = v_task.id and a.field = 'keep' and a.kind = 'suggested' and a.status = 'active'
  ) then
    insert into public.ai_changes (owner_id, row_id, field, before, after, model, kind, batch_id)
    values (v_reading.owner_id, v_task.id, 'keep', null, 'true'::jsonb, v_model, 'suggested', p_reading);
    v_applied := v_applied || 'keep'::text;
  end if;

  return jsonb_build_object(
    'batch_id', p_reading,
    'applied', to_jsonb(v_applied),
    'subtasks', v_n,
    'skipped', to_jsonb(v_skipped)
  );
end;
$$;
comment on function public.apply_photo_reading(uuid, jsonb) is 'S-14: writes a photo reading onto its task as the app''s AI, one undoable batch (service role only).';
revoke execute on function public.apply_photo_reading(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.apply_photo_reading(uuid, jsonb) to service_role;

-- --- AI sort waits for a photo's reading ---------------------------------------------------------

create or replace function public.claim_ai_sort(p_owner uuid, p_ids uuid[] default null, p_force boolean default false, p_limit integer default 20)
returns setof public.tasks
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
    update public.tasks t set
      ai_sort_started_at = now(),
      ai_sort_claimed_at = now(),
      ai_sort_attempts = t.ai_sort_attempts + 1
    where t.id in (
      select c.id from public.tasks c
      where c.owner_id = p_owner
        and c.deleted_at is null
        and (p_ids is null or c.id = any (p_ids))
        and (p_force or (c.ai_sorted_at is null and c.completed_at is null
                         and (c.ai_sort_attempts < 5 or c.ai_sort_claimed_at < now() - interval '1 day')))
        and (c.ai_sort_started_at is null or c.ai_sort_started_at < now() - interval '3 minutes')
        -- S-14: a photo capture waits until its photo is read (or failed), for at most a day.
        and not (c.capture_kind is not distinct from 'photo'
                 and c.captured_at > now() - interval '1 day'
                 and not exists (
                   select 1 from public.photo_readings r
                   where r.task_id = c.id and r.mode = 'new' and r.status in ('done', 'failed')
                 ))
      order by c.captured_at
      limit greatest(p_limit, 0)
      for update skip locked
    )
    returning t.*;
end;
$$;
