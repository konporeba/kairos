-- S-12 phase 3: meeting notes sync to the device (FR-004).
--
-- * The owner may write a pasted note (origin 'paste') through apply_changes: its title, start
--   time and text, nothing else. Wispr notes and every status column stay server-written. Phase 4
--   creates pastes from the device; this phase gives them their entity.
-- * public.apply_changes gains the 'meeting_note' entity (from 20261224090000_week_plans.sql).
-- Additive: column grants, two policies, one function, apply_changes redefined.

-- --- Owner writes: pasted notes only, their own fields only ------------------------------------

grant insert (id, origin, title, started_at, summary, field_edited_at, field_source) on public.meeting_notes to authenticated;
grant update (title, started_at, summary, field_edited_at, field_source) on public.meeting_notes to authenticated;

create policy "owner can insert own pasted meeting notes" on public.meeting_notes for insert to authenticated
  with check (owner_id = (select auth.uid()) and origin = 'paste' and wispr_meeting_id is null);
create policy "owner can update own pasted meeting notes" on public.meeting_notes for update to authenticated
  using (owner_id = (select auth.uid()) and origin = 'paste')
  with check (owner_id = (select auth.uid()) and origin = 'paste');

-- A pasted note's title as stored: trimmed, cut to 300; blank = "Meeting notes".
create function sync.meeting_note_title(value jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select coalesce(nullif(btrim(left(btrim(coalesce(
    case when jsonb_typeof(value) = 'string' then value #>> '{}' end, '')), 300)), ''), 'Meeting notes')
$$;

-- One owner change to a pasted meeting note. A new note needs started_at and some text; the
-- origin, when sent, must be 'paste'. The AI never writes notes this way.
create function sync.apply_meeting_note_change(change jsonb)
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
  v_origin text;
  v_stamps jsonb;
  v_sources jsonb;
  v_apply jsonb;
begin
  perform sync.check_change(change, array['origin', 'title', 'started_at', 'summary'], 'meeting note');
  if coalesce(change ->> 'source', 'owner') = 'ai' then
    raise exception 'the AI may not change meeting notes' using errcode = '22023';
  end if;
  if v_fields ? 'origin' and v_fields ->> 'origin' is distinct from 'paste' then
    raise exception 'only pasted meeting notes come from the device' using errcode = '22023';
  end if;

  -- Read without a lock first: FOR UPDATE also applies the update policy, which hides Wispr
  -- notes, and one of those must be refused, not taken for a new note.
  select m.origin into v_origin from public.meeting_notes m where m.id = v_id;
  if found and v_origin <> 'paste' then
    raise exception 'only pasted meeting notes can be changed' using errcode = '22023';
  end if;

  select m.field_edited_at, m.field_source into v_stamps, v_sources
  from public.meeting_notes m where m.id = v_id for update;

  if not found then
    if not (v_fields ? 'started_at') or (v_fields ->> 'started_at') is null then
      raise exception 'a new meeting note needs started_at' using errcode = '22023';
    end if;
    if length(btrim(coalesce(v_fields ->> 'summary', ''))) = 0 then
      raise exception 'a new meeting note needs its text' using errcode = '22023';
    end if;
    insert into public.meeting_notes (id, origin, title, started_at, summary, field_edited_at, field_source)
    values (
      v_id, 'paste',
      sync.meeting_note_title(v_fields -> 'title'),
      (v_fields ->> 'started_at')::timestamptz,
      v_fields ->> 'summary',
      sync.stamp(v_fields - 'origin', v_at), sync.stamp(v_fields - 'origin', v_src)
    );
    return v_id;
  end if;

  v_apply := sync.winning_fields(change, v_stamps, v_sources) - 'origin';
  -- Blank text never wins: a note keeps what it said.
  if v_apply ? 'summary' and length(btrim(coalesce(v_apply ->> 'summary', ''))) = 0 then
    v_apply := v_apply - 'summary';
  end if;
  if v_apply ? 'started_at' and (v_apply ->> 'started_at') is null then
    v_apply := v_apply - 'started_at';
  end if;
  if v_apply <> '{}' then
    update public.meeting_notes m set
      title      = case when v_apply ? 'title' then sync.meeting_note_title(v_apply -> 'title') else m.title end,
      started_at = case when v_apply ? 'started_at' then (v_apply ->> 'started_at')::timestamptz else m.started_at end,
      summary    = case when v_apply ? 'summary' then v_apply ->> 'summary' else m.summary end,
      field_edited_at = m.field_edited_at || sync.stamp(v_apply, v_at),
      field_source    = m.field_source || sync.stamp(v_apply, v_src)
    where m.id = v_id;
  end if;
  return v_id;
end;
$$;

revoke execute on function sync.meeting_note_title(jsonb) from public, anon, service_role;
revoke execute on function sync.apply_meeting_note_change(jsonb) from public, anon, service_role;
grant execute on function sync.meeting_note_title(jsonb) to authenticated;
grant execute on function sync.apply_meeting_note_change(jsonb) to authenticated;

-- --- The one write entry point, now with meeting notes (from 20261224090000_week_plans.sql) ----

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
  v_setting_ids uuid[] := '{}';
  v_meeting_ids uuid[] := '{}';
  v_plan_ids uuid[] := '{}';
  v_week_ids uuid[] := '{}';
  v_note_ids uuid[] := '{}';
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
      when 'setting' then v_setting_ids := v_setting_ids || sync.apply_setting_change(change);
      when 'meeting' then v_meeting_ids := v_meeting_ids || sync.apply_meeting_change(change);
      when 'day_plan' then v_plan_ids := v_plan_ids || sync.apply_day_plan_change(change);
      when 'week_plan' then v_week_ids := v_week_ids || sync.apply_week_plan_change(change);
      when 'meeting_note' then v_note_ids := v_note_ids || sync.apply_meeting_note_change(change);
      else
        raise exception 'unknown entity: %', coalesce(change ->> 'entity', '(none)') using errcode = '22023';
    end case;
  end loop;

  return jsonb_build_object(
    'task', coalesce((select jsonb_agg(to_jsonb(t)) from public.tasks t where t.id = any (v_task_ids)), '[]'),
    'folder', coalesce((select jsonb_agg(to_jsonb(f)) from public.folders f where f.id = any (v_folder_ids)), '[]'),
    'list', coalesce((select jsonb_agg(to_jsonb(l)) from public.lists l where l.id = any (v_list_ids)), '[]'),
    'tag', coalesce((select jsonb_agg(to_jsonb(g)) from public.tags g where g.id = any (v_tag_ids)), '[]'),
    'ai_change', coalesce((select jsonb_agg(to_jsonb(a)) from public.ai_changes a where a.id = any (v_ai_ids)), '[]'),
    'setting', coalesce((select jsonb_agg(to_jsonb(s)) from public.owner_settings s where s.id = any (v_setting_ids)), '[]'),
    'meeting', coalesce((select jsonb_agg(to_jsonb(m)) from public.meetings m where m.id = any (v_meeting_ids)), '[]'),
    'day_plan', coalesce((select jsonb_agg(to_jsonb(p)) from public.day_plans p where p.id = any (v_plan_ids)), '[]'),
    'week_plan', coalesce((select jsonb_agg(to_jsonb(w)) from public.week_plans w where w.id = any (v_week_ids)), '[]'),
    'meeting_note', coalesce((select jsonb_agg(to_jsonb(n)) from public.meeting_notes n where n.id = any (v_note_ids)), '[]')
  );
end;
$$;
