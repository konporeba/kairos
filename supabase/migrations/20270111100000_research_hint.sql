-- S-28 phase 4: the AI suggests research (FR-036). The AI sort marks tasks that clearly need
-- outside information with a likely kind; the task screen offers "Research this?" until the
-- owner researches or dismisses it.
--
-- * tasks.research_hint: nearby | products | topic, written by the AI sort through
--   public.apply_ai_sort, so each hint is logged in ai_changes with before/after and can be
--   undone. The owner may only clear it (that is what Undo does); never set it.
-- * tasks.research_dismissed_at: the owner's "Dismiss"; the AI never sets it. A dismissed (or
--   completed) task gets no hint from a later sort.
-- Not destructive: two nullable columns; sync.apply_task_change redefined from
-- 20270110090000_stuck_decisions.sql and public.apply_ai_sort from 20261217090000_ai_change_log.sql
-- (every existing field and branch kept).

alter table public.tasks
  add column research_hint text check (research_hint is null or research_hint in ('nearby', 'products', 'topic')),
  add column research_dismissed_at timestamptz;
comment on column public.tasks.research_hint is 'The kind of research the AI suggests for this task (S-28); the AI''s, the owner may only clear it.';
comment on column public.tasks.research_dismissed_at is 'When the owner dismissed the research suggestion (S-28); the AI never sets it.';
grant update (research_hint, research_dismissed_at) on public.tasks to authenticated;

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
    'research_hint', 'research_dismissed_at'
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

  select t.field_edited_at, t.field_source, t.due_time, t.start_time
  into v_stamps, v_sources, v_due_time, v_start_time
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
      research_hint, research_dismissed_at,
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

  -- repeat_of is set when a copy is created, never changed later.
  v_fields := v_fields - 'repeat_of';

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

create or replace function public.apply_ai_sort(p_owner uuid, p_task uuid, p_decisions jsonb, p_batch uuid default null)
returns setof public.ai_changes
language plpgsql
security definer
set search_path = ''
as $$
declare
  ai_fields constant text[] := array['title', 'list_id', 'tag_ids', 'important', 'urgent', 'keywords', 'research_hint'];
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

  -- S-28: a research hint only on a task the owner has not completed and whose suggestion they
  -- have not dismissed, and only as an applied value (never a suggestion to accept).
  select coalesce(jsonb_agg(x.value), '[]') into p_decisions
  from jsonb_array_elements(p_decisions) as x
  where x.value ->> 'field' is distinct from 'research_hint'
     or (x.value ->> 'kind' = 'applied'
         and v_before ->> 'completed_at' is null
         and v_before ->> 'research_dismissed_at' is null);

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
