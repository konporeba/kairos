-- S-14 phase 1: photo capture (FR-005). The owner captures a photo with a note; the task is saved
-- on the device first, with the photo as its first attachment (S-15), and the read-photo function
-- reads it with the app's AI. Not destructive: two nullable columns, two tables, functions and a
-- trigger.
--
-- * tasks.capture_kind: 'photo' for a photo capture, else null. The owner's, set on insert only
--   (sync.apply_task_change redefined from 20270117130000_notes_owner_only.sql with only that
--   field added; the AI never sets it).
-- * task_attachments.read_mode: 'new' (read onto a new photo capture) or 'add' (read onto an open
--   task, adding only); set on insert only, images the reader takes only
--   (sync.apply_task_attachment_change redefined from 20270117100000_task_attachments.sql).
-- * public.photo_readings: one row per photo to read, queued → running → done | failed, queued
--   by a trigger when its attachment row arrives (only after its file is uploaded), so an offline
--   capture starts its reading when it syncs. The owner reads them (not synced); every write goes
--   through the functions below or the read-photo function (service role).
-- * public.retry_photo_reading: the owner's Try again (at most 10 a day).
-- * public.claim_photo_reading / public.finish_photo_reading: the read-photo function's claim and
--   finish (service role only). A reading stuck running for 3 minutes is retried once, then failed.

-- --- Photo captures ----------------------------------------------------------------------------

alter table public.tasks
  add column capture_kind text check (capture_kind is null or capture_kind = 'photo');
comment on column public.tasks.capture_kind is 'How the task was captured (S-14): photo, or null for any other capture. Set on insert only.';
-- Insert only: tasks keeps its table-wide insert grant, and update stays column-limited (F7).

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
    'keywords', 'completed_at', 'deleted_at', 'captured_at', 'board_status', 'reminders',
    'repeat_rule', 'repeat_from', 'repeat_of',
    'waiting_for', 'follow_up_on', 'follow_up_count', 'followed_up_on',
    'meeting_note_id', 'source_quote', 'project_id',
    'completed_estimate_minutes', 'completed_estimate_source',
    'stuck_decided_at',
    'research_hint', 'research_dismissed_at',
    'notes',
    'capture_kind'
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
  v_inserted integer := 0;
  v_waiting text;
  v_old_notes text;
  v_new_notes text;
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
  -- S-08: the board status is the owner's alone; the AI never sets it.
  if v_fields ? 'board_status' then
    if v_source = 'ai' then
      raise exception 'the AI may not set board_status' using errcode = '22023';
    end if;
    if coalesce(v_fields ->> 'board_status', '') not in ('todo', 'doing') then
      raise exception 'board_status must be todo or doing' using errcode = '22023';
    end if;
  end if;

  -- S-10: reminders are the owner's alone; the AI never sets them. Odd shapes are cleaned
  -- (sync.reminders), never refused.
  if v_fields ? 'reminders' and v_source = 'ai' then
    raise exception 'the AI may not set reminders' using errcode = '22023';
  end if;

  -- S-10: repeats are the owner's alone.
  if v_source = 'ai' and (v_fields ? 'repeat_rule' or v_fields ? 'repeat_from' or v_fields ? 'repeat_of') then
    raise exception 'the AI may not set repeats' using errcode = '22023';
  end if;
  if v_fields ? 'repeat_from' and coalesce(v_fields ->> 'repeat_from', '') not in ('due', 'completion') then
    raise exception 'repeat_from must be due or completion' using errcode = '22023';
  end if;
  if v_fields ->> 'repeat_rule' is not null
     and not (v_fields ->> 'repeat_rule' like 'DTSTART:%' and v_fields ->> 'repeat_rule' like '%RRULE:FREQ=%') then
    raise exception 'repeat_rule is not a repeat rule' using errcode = '22023';
  end if;

  -- S-11: waiting-for is the owner's alone.
  if v_source = 'ai' and (v_fields ? 'waiting_for' or v_fields ? 'follow_up_on'
                          or v_fields ? 'follow_up_count' or v_fields ? 'followed_up_on') then
    raise exception 'the AI may not set waiting-for' using errcode = '22023';
  end if;

  -- S-25: the project is the owner's alone.
  if v_source = 'ai' and v_fields ? 'project_id' then
    raise exception 'the AI may not set project_id' using errcode = '22023';
  end if;

  -- S-26: the completion estimate comes from the owner's device only.
  if v_source = 'ai' and (v_fields ? 'completed_estimate_minutes' or v_fields ? 'completed_estimate_source') then
    raise exception 'the AI may not set the completion estimate' using errcode = '22023';
  end if;

  -- S-15: notes are the owner's alone; the app's AI features read them, never write them. (The AI
  -- tools and the chat write as the owner through public.apply_agent_changes.)
  if v_source = 'ai' and v_fields ? 'notes' then
    raise exception 'the AI may not set notes' using errcode = '22023';
  end if;

  -- S-14: how a task was captured is the owner's, set once on insert; the AI never sets it.
  if v_source = 'ai' and v_fields ? 'capture_kind' then
    raise exception 'the AI may not set capture_kind' using errcode = '22023';
  end if;
  if v_fields ? 'capture_kind' and v_fields ->> 'capture_kind' is not null
     and v_fields ->> 'capture_kind' <> 'photo' then
    raise exception 'capture_kind must be photo or null' using errcode = '22023';
  end if;

  -- S-21: the stuck decision is the owner's alone.
  if v_source = 'ai' and v_fields ? 'stuck_decided_at' then
    raise exception 'the AI may not set stuck_decided_at' using errcode = '22023';
  end if;

  -- S-28: the research hint is the AI's; the owner may only clear it (as Undo does). The
  -- dismissal is the owner's alone.
  if v_fields ? 'research_hint' then
    if v_source = 'owner' and v_fields ->> 'research_hint' is not null then
      raise exception 'only the AI may suggest research' using errcode = '22023';
    end if;
    if v_fields ->> 'research_hint' is not null and v_fields ->> 'research_hint' not in ('nearby', 'products', 'topic') then
      raise exception 'research_hint must be nearby, products or topic' using errcode = '22023';
    end if;
  end if;
  if v_source = 'ai' and v_fields ? 'research_dismissed_at' then
    raise exception 'the AI may not dismiss a research suggestion' using errcode = '22023';
  end if;

  -- S-15: notes are plain text, at most 20,000 characters (refused, never cut).
  if v_fields ? 'notes' then
    v_new_notes := sync.note_text(v_fields -> 'notes');
  end if;

  select t.field_edited_at, t.field_source, t.due_time, t.start_time, t.notes
  into v_stamps, v_sources, v_due_time, v_start_time, v_old_notes
  from public.tasks t
  where t.id = v_id
  for update;

  if not found then
    -- The AI's half of a repeat copy (its list, tags, priority) for a copy skipped as a
    -- duplicate: nothing to apply it to, and nothing for the owner to fix.
    -- Only the fields a copy's AI half carries (review F5): any other AI change for a missing
    -- row is still refused.
    if v_source = 'ai' and not (v_fields ? 'title' and v_fields ? 'raw_input' and v_fields ? 'captured_at')
       and not exists (
         select 1 from jsonb_object_keys(v_fields) k
         where k not in ('list_id', 'tag_ids', 'keywords', 'important', 'urgent', 'duration_minutes')
       ) then
      return v_id;
    end if;
    if not (v_fields ? 'title' and v_fields ? 'raw_input' and v_fields ? 'captured_at') then
      raise exception 'a new task needs title, raw_input and captured_at' using errcode = '22023';
    end if;
    v_waiting := sync.waiting_name(v_fields -> 'waiting_for');
    insert into public.tasks (
      id, owner_id, title, raw_input, due_date, due_time, important, urgent,
      start_date, start_time, duration_minutes, list_id, tag_ids, parent_id, checklist, keywords,
      completed_at, deleted_at, captured_at, board_status, reminders,
      repeat_rule, repeat_from, repeat_of,
      waiting_for, follow_up_on, follow_up_count, followed_up_on,
      meeting_note_id, source_quote, project_id,
      completed_estimate_minutes, completed_estimate_source, stuck_decided_at,
      research_hint, research_dismissed_at, notes, capture_kind,
      ai_sorted_at, field_edited_at, field_source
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
      coalesce(v_fields ->> 'board_status', 'todo'),
      case when v_fields ->> 'due_date' is null then '[]'::jsonb else sync.reminders(v_fields -> 'reminders') end,
      case when v_fields ->> 'due_date' is null then null else v_fields ->> 'repeat_rule' end,
      coalesce(v_fields ->> 'repeat_from', 'due'),
      nullif(sync.uuid_or_null(v_fields ->> 'repeat_of'), v_id),
      v_waiting,
      -- S-11: a waiting task always has a follow-up; not waiting, none.
      case when v_waiting is null then null
           else coalesce((v_fields ->> 'follow_up_on')::date, sync.default_follow_up((v_fields ->> 'due_date')::date)) end,
      coalesce(sync.follow_up_count(v_fields -> 'follow_up_count'), 0),
      (v_fields ->> 'followed_up_on')::date,
      -- S-12: the meeting a task came from (only one of the owner's own) and the quote.
      sync.own_meeting_note(v_fields -> 'meeting_note_id'),
      sync.source_quote(v_fields -> 'source_quote'),
      sync.uuid_or_null(v_fields ->> 'project_id'),
      sync.duration(v_fields -> 'completed_estimate_minutes'),
      sync.estimate_source(v_fields -> 'completed_estimate_source'),
      (v_fields ->> 'stuck_decided_at')::timestamptz,
      v_fields ->> 'research_hint',
      (v_fields ->> 'research_dismissed_at')::timestamptz,
      coalesce(v_new_notes, ''),
      v_fields ->> 'capture_kind',
      -- A copy carries the sorting of the task it repeats: the AI does not sort it again.
      case when sync.uuid_or_null(v_fields ->> 'repeat_of') is null then null else now() end,
      (select coalesce(jsonb_object_agg(k, to_jsonb(v_edited_at)), '{}') from jsonb_object_keys(v_fields) as k),
      (select coalesce(jsonb_object_agg(k, to_jsonb(v_source)), '{}') from jsonb_object_keys(v_fields) as k)
    )
    -- A second live copy of the same task (another device completed it too): skipped quietly.
    on conflict (repeat_of) where repeat_of is not null and deleted_at is null do nothing;
    get diagnostics v_inserted = row_count;
    -- A new top-level copy: carry over the original's live subtasks the device no longer held
    -- (it keeps completed rows for 7 days only). The device sends its own subtask copies first,
    -- so only the missing ones are added here (review F3).
    if v_inserted = 1 and v_fields ->> 'repeat_of' is not null and v_fields ->> 'parent_id' is null then
      perform sync.copy_missing_subtasks(v_id, (v_fields ->> 'repeat_of')::uuid, (v_fields ->> 'due_date')::date, v_edited_at);
    end if;
    return v_id;
  end if;

  -- repeat_of is set when a copy is created, never changed later; so is capture_kind (S-14).
  v_fields := v_fields - 'repeat_of' - 'capture_kind';

  for v_key in select jsonb_object_keys(v_fields) loop
    -- Later edit wins; equal stamp is a replay (no-op); the AI never overwrites the owner,
    -- except a title still exactly as captured (the AI may correct it once; see header).
    -- The owner always beats a value the AI set, whatever the stamps (review F3): an edit made
    -- offline before the AI ran still wins when it arrives. Not the capture itself (stamped at
    -- captured_at): a re-sent capture must not undo the AI's fix of the captured title.
    if (v_stamps ->> v_key is null or v_edited_at > (v_stamps ->> v_key)::timestamptz
        or (v_source = 'owner' and coalesce(v_sources ->> v_key, '') = 'ai'
            and v_edited_at > coalesce((v_stamps ->> 'captured_at')::timestamptz, '-infinity')))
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

  -- S-15: no note text is ever lost. A winning edit keeps the text it replaces; a losing one
  -- (a stale offline edit) is kept itself. Here, not in a trigger: a dropped edit never updates.
  if v_fields ? 'notes' and v_new_notes is distinct from v_old_notes then
    if v_apply ? 'notes' then
      perform sync.save_note_version(v_id, v_old_notes, case when v_source = 'ai' then 'ai' else 'replaced' end);
    else
      perform sync.save_note_version(v_id, v_new_notes, 'lost_edit');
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
      board_status = case when v_apply ? 'board_status' then v_apply ->> 'board_status' else t.board_status end,
      -- Reminders are relative to the due date: without a date there are none.
      reminders    = case
                       when (case when v_apply ? 'due_date' then (v_apply ->> 'due_date')::date else t.due_date end) is null then '[]'::jsonb
                       when v_apply ? 'reminders' then sync.reminders(v_apply -> 'reminders')
                       else t.reminders
                     end,
      -- A repeat steps from the due date: without a date the task does not repeat.
      repeat_rule  = case
                       when (case when v_apply ? 'due_date' then (v_apply ->> 'due_date')::date else t.due_date end) is null then null
                       when v_apply ? 'repeat_rule' then v_apply ->> 'repeat_rule'
                       else t.repeat_rule
                     end,
      repeat_from  = case when v_apply ? 'repeat_from' then v_apply ->> 'repeat_from' else t.repeat_from end,
      waiting_for  = case when v_apply ? 'waiting_for' then sync.waiting_name(v_apply -> 'waiting_for') else t.waiting_for end,
      -- S-11: a waiting task always has a follow-up (the default when none is given); when
      -- waiting ends, none. The count and last follow-up stay as history.
      follow_up_on = case
                       when (case when v_apply ? 'waiting_for' then sync.waiting_name(v_apply -> 'waiting_for') else t.waiting_for end) is null then null
                       else coalesce(
                         case when v_apply ? 'follow_up_on' then (v_apply ->> 'follow_up_on')::date else t.follow_up_on end,
                         sync.default_follow_up(case when v_apply ? 'due_date' then (v_apply ->> 'due_date')::date else t.due_date end))
                     end,
      follow_up_count = case when v_apply ? 'follow_up_count'
                             then coalesce(sync.follow_up_count(v_apply -> 'follow_up_count'), t.follow_up_count)
                             else t.follow_up_count end,
      followed_up_on = case when v_apply ? 'followed_up_on' then (v_apply ->> 'followed_up_on')::date else t.followed_up_on end,
      meeting_note_id = case when v_apply ? 'meeting_note_id' then sync.own_meeting_note(v_apply -> 'meeting_note_id') else t.meeting_note_id end,
      source_quote = case when v_apply ? 'source_quote' then sync.source_quote(v_apply -> 'source_quote') else t.source_quote end,
      project_id   = case when v_apply ? 'project_id' then sync.uuid_or_null(v_apply ->> 'project_id') else t.project_id end,
      completed_estimate_minutes = case when v_apply ? 'completed_estimate_minutes'
                                        then sync.duration(v_apply -> 'completed_estimate_minutes')
                                        else t.completed_estimate_minutes end,
      completed_estimate_source = case when v_apply ? 'completed_estimate_source'
                                       then sync.estimate_source(v_apply -> 'completed_estimate_source')
                                       else t.completed_estimate_source end,
      stuck_decided_at = case when v_apply ? 'stuck_decided_at' then (v_apply ->> 'stuck_decided_at')::timestamptz else t.stuck_decided_at end,
      research_hint = case when v_apply ? 'research_hint' then v_apply ->> 'research_hint' else t.research_hint end,
      research_dismissed_at = case when v_apply ? 'research_dismissed_at' then (v_apply ->> 'research_dismissed_at')::timestamptz else t.research_dismissed_at end,
      notes = case when v_apply ? 'notes' then v_new_notes else t.notes end,
      field_edited_at = t.field_edited_at
        || (select jsonb_object_agg(k, to_jsonb(v_edited_at)) from jsonb_object_keys(v_apply) as k),
      field_source = t.field_source
        || (select jsonb_object_agg(k, to_jsonb(v_source)) from jsonb_object_keys(v_apply) as k)
    where t.id = v_id;

    -- S-21: a decision covers the postponement its own save just recorded (the trigger ran
    -- at the end of the update above; its created_at is this transaction's now()), so booking
    -- a slot does not prompt again at once. Only this transaction's: a roll-over made while the
    -- decision waited offline still brings the prompt back. Also when this decision lost to a
    -- later one from another device (not in v_apply): this save's booking is still covered.
    if v_fields ->> 'stuck_decided_at' is not null then
      update public.tasks t set
        stuck_decided_at = greatest(t.stuck_decided_at,
          (select max(p.created_at) from public.postponements p where p.task_id = v_id and p.created_at >= now()))
      where t.id = v_id;
    end if;
  end if;
  return v_id;
end;
$$;

-- --- Photos to read ----------------------------------------------------------------------------

alter table public.task_attachments
  add column read_mode text check (read_mode is null or read_mode in ('new', 'add'));
comment on column public.task_attachments.read_mode is 'S-14: read this photo with the AI: new (a photo capture) or add (onto an open task). Insert only.';
grant insert (read_mode) on public.task_attachments to authenticated;

create or replace function sync.apply_task_attachment_change(change jsonb)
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
  v_row public.task_attachments;
  v_apply jsonb;
  v_task uuid;
  v_path text;
begin
  perform sync.check_change(change, array['task_id', 'file_path', 'name', 'mime_type', 'size_bytes', 'removed_at', 'read_mode'], 'attachment');
  if coalesce(change ->> 'source', 'owner') <> 'owner' then
    raise exception 'only the owner attaches files' using errcode = '42501';
  end if;

  select * into v_row from public.task_attachments a where a.id = v_id for update;

  if not found then
    v_task := sync.uuid_or_null(v_fields ->> 'task_id');
    v_path := v_fields ->> 'file_path';
    if v_task is null or v_path is null or v_fields ->> 'name' is null or v_fields ->> 'mime_type' is null
       or jsonb_typeof(v_fields -> 'size_bytes') is distinct from 'number' then
      raise exception 'a new attachment needs task_id, file_path, name, mime_type and size_bytes' using errcode = '22023';
    end if;
    -- The owner's own task only (RLS hides other owners' tasks). 22023: bad data, set aside.
    if not exists (select 1 from public.tasks t where t.id = v_task) then
      raise exception 'a file can only be attached to your own task' using errcode = '22023';
    end if;
    -- Upload, then row: the file must already be in the owner's folder.
    if not exists (select 1 from storage.objects o where o.bucket_id = 'attachments' and o.name = v_path) then
      raise exception 'the attachment''s file is not uploaded' using errcode = '22023';
    end if;
    -- S-14: a photo to read (onto a new capture, or added to an open task): images the reader
    -- takes only. Set on insert; never changed later.
    if v_fields ->> 'read_mode' is not null then
      if v_fields ->> 'read_mode' not in ('new', 'add') then
        raise exception 'read_mode must be new or add' using errcode = '22023';
      end if;
      if v_fields ->> 'mime_type' not in ('image/jpeg', 'image/png', 'image/webp') then
        raise exception 'only a JPEG, PNG or WebP photo can be read' using errcode = '22023';
      end if;
    end if;
    if (v_fields ->> 'removed_at') is null then
      perform sync.check_attachment_cap(v_task);
    end if;
    insert into public.task_attachments (id, task_id, file_path, name, mime_type, size_bytes, removed_at, read_mode, field_edited_at, field_source)
    values (
      v_id, v_task, v_path, left(btrim(v_fields ->> 'name'), 200), v_fields ->> 'mime_type',
      (v_fields ->> 'size_bytes')::bigint, (v_fields ->> 'removed_at')::timestamptz,
      v_fields ->> 'read_mode',
      sync.stamp(v_fields, v_at), sync.stamp(v_fields, v_src)
    );
    return v_id;
  end if;

  -- Only Remove / Undo changes a link; a purged file cannot come back.
  v_apply := sync.winning_fields(change, v_row.field_edited_at, v_row.field_source);
  if v_apply ? 'removed_at' and v_row.purged_at is null then
    if (v_apply ->> 'removed_at') is null and v_row.removed_at is not null then
      perform sync.check_attachment_cap(v_row.task_id);
    end if;
    update public.task_attachments a set
      removed_at = (v_apply ->> 'removed_at')::timestamptz,
      field_edited_at = a.field_edited_at || jsonb_build_object('removed_at', v_at),
      field_source = a.field_source || jsonb_build_object('removed_at', v_src)
    where a.id = v_id;
  end if;
  return v_id;
end;
$$;

-- --- Readings ----------------------------------------------------------------------------------

create table public.photo_readings (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  task_id uuid not null references public.tasks (id) on delete cascade,
  attachment_id uuid not null unique references public.task_attachments (id) on delete cascade,
  mode text not null check (mode in ('new', 'add')),
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  attempt smallint not null default 0 check (attempt >= 0),
  claimed_at timestamptz,
  error text check (error is null or char_length(error) <= 500),
  model text,
  -- clock_timestamp(): readings queued in one transaction still order.
  created_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz
);
comment on table public.photo_readings is 'S-14: readings of captured photos; written only by the trigger on task_attachments, retry_photo_reading and the read-photo function.';
comment on column public.photo_readings.mode is 'new: may set the title and suggest keep?; add: only adds (subtasks, notes, empty dates).';
comment on column public.photo_readings.attempt is 'Claims so far: a reading stuck running is retried once (attempt 2), then failed. Try again resets it.';

-- The sweep's query, and the task screen's latest reading.
create index photo_readings_pending_idx on public.photo_readings (created_at) where status in ('queued', 'running');
create index photo_readings_task_idx on public.photo_readings (task_id, created_at desc);

alter table public.photo_readings enable row level security;

create policy "owner can read own photo readings"
  on public.photo_readings for select
  to authenticated
  using (owner_id = (select auth.uid()));
create policy "no tool tokens" on public.photo_readings as restrictive for all to authenticated
  using (not (select sync.is_tool_token())) with check (not (select sync.is_tool_token()));

-- No write policies or grants: readings change only through the functions below (security
-- definer) or the service role.
revoke insert, update, delete, truncate on public.photo_readings from anon, authenticated;
revoke all on public.photo_readings from anon;

-- A finished reading gets its finish time.
create function public.photo_readings_finished()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status in ('done', 'failed') and old.status not in ('done', 'failed') then
    new.finished_at := coalesce(new.finished_at, now());
  elsif new.status not in ('done', 'failed') then
    new.finished_at := null;
  end if;
  return new;
end;
$$;
revoke execute on function public.photo_readings_finished() from public, anon, authenticated, service_role;

create trigger photo_readings_set_finished_at
  before update of status on public.photo_readings
  for each row execute function public.photo_readings_finished();

-- An attachment that asks to be read queues one reading. Its row is accepted only once its file
-- is uploaded, so the file is always there to read. Security definer: the owner cannot write
-- readings directly.
create function sync.queue_photo_reading()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.photo_readings (owner_id, task_id, attachment_id, mode)
  values (new.owner_id, new.task_id, new.id, new.read_mode)
  on conflict (attachment_id) do nothing;
  return null;
end;
$$;
revoke execute on function sync.queue_photo_reading() from public, anon, authenticated;

create trigger task_attachments_queue_photo_reading after insert on public.task_attachments
  for each row when (new.read_mode is not null and new.removed_at is null)
  execute function sync.queue_photo_reading();

-- --- Try again ---------------------------------------------------------------------------------

create table public.photo_reading_usage (
  owner_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  retries smallint not null default 0 check (retries >= 0),
  primary key (owner_id, day)
);
comment on table public.photo_reading_usage is 'S-14: Try again taps per owner and local day (the cap is 10). Written only by retry_photo_reading.';

alter table public.photo_reading_usage enable row level security;

create policy "owner can read own photo reading usage"
  on public.photo_reading_usage for select
  to authenticated
  using (owner_id = (select auth.uid()));
create policy "no tool tokens" on public.photo_reading_usage as restrictive for all to authenticated
  using (not (select sync.is_tool_token())) with check (not (select sync.is_tool_token()));

revoke insert, update, delete, truncate on public.photo_reading_usage from anon, authenticated;
revoke all on public.photo_reading_usage from anon;

-- Queues a failed reading of the owner's again, from a fresh first attempt; the app then calls
-- read-photo (the sweep catches it otherwise). 55000 when the reading has not failed; 54000 past
-- 10 retries on the owner's local day.
create function public.retry_photo_reading(p_reading uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := auth.uid();
  v_reading public.photo_readings;
  v_today date;
  v_retries integer;
begin
  if v_owner is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  select * into v_reading from public.photo_readings r
  where r.id = p_reading and r.owner_id = v_owner
  for update;
  if not found then
    raise exception 'no such photo reading' using errcode = 'P0002';
  end if;
  if v_reading.status <> 'failed' then
    raise exception 'This photo is not waiting to be read again.' using errcode = '55000';
  end if;

  v_today := sync.owner_today(v_owner);
  delete from public.photo_reading_usage u where u.owner_id = v_owner and u.day < v_today - 7;
  insert into public.photo_reading_usage as u (owner_id, day, retries) values (v_owner, v_today, 1)
  on conflict (owner_id, day) do update set retries = u.retries + 1
  returning u.retries into v_retries;
  if v_retries > 10 then
    raise exception 'Today''s 10 retries are used up. Try again tomorrow.' using errcode = '54000';
  end if;

  update public.photo_readings r set
    status = 'queued',
    attempt = 0,
    claimed_at = null,
    error = null
  where r.id = p_reading;
end;
$$;
comment on function public.retry_photo_reading(uuid) is 'S-14: queues a failed photo reading again (owner only, 10 a day).';
revoke execute on function public.retry_photo_reading(uuid) from public, anon, service_role;
grant execute on function public.retry_photo_reading(uuid) to authenticated;

-- --- The function's claim and finish -----------------------------------------------------------

-- Moves readings to 'running' for one read-photo call and returns them. Without p_sweep: only
-- p_reading. With p_sweep: up to 3 readings, oldest first, after failing those that went stale on
-- their retry. Eligible: queued, or running with a claim older than 3 minutes on the first
-- attempt. Skips rows another call has locked, so device and sweep never read one photo twice.
create function public.claim_photo_reading(p_reading uuid default null, p_sweep boolean default false)
returns setof public.photo_readings
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_sweep then
    update public.photo_readings r set
      status = 'failed',
      error = coalesce(r.error, 'Reading the photo didn''t finish in time.')
    where r.status = 'running' and r.claimed_at < now() - interval '3 minutes' and r.attempt >= 2;
  elsif p_reading is null then
    raise exception 'name a reading, or sweep' using errcode = '22023';
  end if;

  return query
    update public.photo_readings r set
      status = 'running',
      attempt = r.attempt + 1,
      claimed_at = now()
    where r.id in (
      select c.id from public.photo_readings c
      where (p_sweep or c.id = p_reading)
        and (c.status = 'queued'
             or (c.status = 'running' and c.claimed_at < now() - interval '3 minutes' and c.attempt < 2))
      order by c.created_at
      limit case when p_sweep then 3 else 1 end
      for update skip locked
    )
    returning r.*;
end;
$$;
comment on function public.claim_photo_reading(uuid, boolean) is 'S-14: the read-photo function''s atomic claim (service role only).';
revoke execute on function public.claim_photo_reading(uuid, boolean) from public, anon, authenticated;
grant execute on function public.claim_photo_reading(uuid, boolean) to service_role;

-- Ends a running reading: done, failed (with the reason the owner sees), or queued (given back
-- for the sweep to retry, its attempt kept). Writes nothing unless the reading is running;
-- returns whether it wrote.
create function public.finish_photo_reading(p_reading uuid, p_status text, p_error text default null, p_model text default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if p_status is null or p_status not in ('done', 'failed', 'queued') then
    raise exception 'a reading finishes as done, failed or queued' using errcode = '22023';
  end if;
  update public.photo_readings r set
    status = p_status,
    error = case when p_status = 'done' then null else left(nullif(btrim(coalesce(p_error, '')), ''), 500) end,
    model = coalesce(left(nullif(btrim(coalesce(p_model, '')), ''), 100), r.model),
    claimed_at = case when p_status = 'queued' then null else r.claimed_at end
  where r.id = p_reading and r.status = 'running';
  get diagnostics v_count = row_count;
  return v_count = 1;
end;
$$;
comment on function public.finish_photo_reading(uuid, text, text, text) is 'S-14: ends a running photo reading (service role only).';
revoke execute on function public.finish_photo_reading(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.finish_photo_reading(uuid, text, text, text) to service_role;
