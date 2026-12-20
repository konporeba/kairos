-- S-11 phase 1: waiting-for follow-ups (FR-027).
--
-- A task can wait for a person (free text) with a follow-up date. Waiting tasks are someone
-- else's work: the nightly roll-over leaves them alone and moving their due date is not a
-- postponement. The owner's alone, like reminders: the AI never sets these fields.
--   waiting_for      the person, trimmed, at most 80 characters; null = not waiting
--   follow_up_on     the next follow-up; null when not waiting. A waiting task always has one:
--                    if a change leaves it empty, 3 days from today (the owner's day), or the
--                    due date when sooner, or today when the due date has passed.
--   follow_up_count  follow-ups made so far; kept when waiting ends (history)
--   followed_up_on   the day of the last follow-up; kept when waiting ends
-- Plus owner_settings.follow_up_time: when follow-up nudges arrive (phase 3).
-- Additive: four columns with defaults, one setting column, three helpers, and four functions
-- redefined (sync.apply_task_change from 20261227090000, sync.apply_setting_change from
-- 20261225100000, jobs.rollover_owner from 20261220090000, public.record_owner_postponement
-- from 20261222090000).

alter table public.tasks
  add column waiting_for text
    constraint tasks_waiting_for_check check (waiting_for is null or (waiting_for = btrim(waiting_for) and length(waiting_for) between 1 and 80)),
  add column follow_up_on date,
  add column follow_up_count integer not null default 0
    constraint tasks_follow_up_count_check check (follow_up_count >= 0),
  add column followed_up_on date,
  add constraint tasks_follow_up_waiting_check check (waiting_for is not null or follow_up_on is null);

comment on column public.tasks.waiting_for is 'Who the owner is waiting on (owner only); null = not waiting. Waiting tasks are not planned, rolled over or counted as postponements.';
comment on column public.tasks.follow_up_on is 'The next follow-up of a waiting task (owner only); null when not waiting.';
comment on column public.tasks.follow_up_count is 'Follow-ups made so far (owner only); kept when waiting ends.';
comment on column public.tasks.followed_up_on is 'The day of the last follow-up (owner only); kept when waiting ends.';

grant update (waiting_for, follow_up_on, follow_up_count, followed_up_on) on public.tasks to authenticated;

-- Due follow-ups (Today, the follow-up job in phase 3).
create index tasks_follow_up_idx on public.tasks (follow_up_on)
  where waiting_for is not null and completed_at is null and deleted_at is null;

alter table public.owner_settings
  add column follow_up_time time not null default '09:00';
comment on column public.owner_settings.follow_up_time is 'When follow-up nudges arrive, in the owner''s time zone.';

-- The person as stored: trimmed, inner runs of spaces kept, cut to 80; empty = not waiting.
-- Odd values are cleaned, never refused (a refused change would block the device's outbox).
create function sync.waiting_name(value jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(btrim(left(btrim(value #>> '{}'), 80)), '')
  where jsonb_typeof(value) = 'string'
$$;

revoke execute on function sync.waiting_name(jsonb) from public, anon;
grant execute on function sync.waiting_name(jsonb) to authenticated, service_role;

-- A follow-up count: a whole number from 0, else null (the caller keeps the current count).
create function sync.follow_up_count(value jsonb)
returns integer
language sql
immutable
set search_path = ''
as $$
  select (value #>> '{}')::integer
  where jsonb_typeof(value) = 'number' and (value #>> '{}') ~ '^[0-9]{1,6}$'
$$;

revoke execute on function sync.follow_up_count(jsonb) from public, anon;
grant execute on function sync.follow_up_count(jsonb) to authenticated, service_role;

-- The default follow-up for the signed-in owner: 3 days from today, or the due date when
-- sooner, never before today. The device's defaultFollowUp (src/lib/waiting.ts) matches it.
create function sync.default_follow_up(p_due date)
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select least(d.today + 3, greatest(coalesce(p_due, d.today + 3), d.today))
  from (select sync.owner_today(auth.uid()) as today) d
$$;

revoke execute on function sync.default_follow_up(date) from public, anon, service_role;
grant execute on function sync.default_follow_up(date) to authenticated;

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
    'waiting_for', 'follow_up_on', 'follow_up_count', 'followed_up_on'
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
      field_edited_at = t.field_edited_at
        || (select jsonb_object_agg(k, to_jsonb(v_edited_at)) from jsonb_object_keys(v_apply) as k),
      field_source = t.field_source
        || (select jsonb_object_agg(k, to_jsonb(v_source)) from jsonb_object_keys(v_apply) as k)
    where t.id = v_id;
  end if;
  return v_id;
end;
$$;

-- S-11: the follow-up time joins the settings the owner can change.
create or replace function sync.apply_setting_change(change jsonb)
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
  perform sync.check_change(change, array['work_start', 'work_end', 'best_start', 'best_end', 'work_days', 'time_zone', 'follow_up_time'], 'setting');
  if v_id is distinct from auth.uid() then
    raise exception 'a setting change must name the signed-in owner' using errcode = '42501';
  end if;
  -- Refuse a bad set before anything is written, whether or not it would win.
  if v_fields ? 'work_days' then
    perform sync.work_days(v_fields -> 'work_days');
  end if;
  -- S-10: a time zone Postgres knows (reminders, the roll-over and "today" use it).
  if v_fields ? 'time_zone' and not exists (select 1 from pg_catalog.pg_timezone_names where name = v_fields ->> 'time_zone') then
    raise exception 'unknown time zone: %', v_fields ->> 'time_zone' using errcode = '22023';
  end if;
  -- S-11: HH:MM.
  if v_fields ? 'follow_up_time' and coalesce(v_fields ->> 'follow_up_time', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
    raise exception 'follow_up_time must be HH:MM' using errcode = '22023';
  end if;

  select s.field_edited_at, s.field_source into v_stamps, v_sources
  from public.owner_settings s where s.owner_id = v_id for update;

  if not found then
    insert into public.owner_settings (owner_id, field_edited_at, field_source) values (v_id, '{}', '{}');
    v_stamps := '{}';
    v_sources := '{}';
  end if;

  v_apply := sync.winning_fields(change, v_stamps, v_sources);
  if v_apply <> '{}' then
    update public.owner_settings s set
      work_start = case when v_apply ? 'work_start' then (v_apply ->> 'work_start')::time else s.work_start end,
      work_end   = case when v_apply ? 'work_end' then (v_apply ->> 'work_end')::time else s.work_end end,
      best_start = case when v_apply ? 'best_start' then (v_apply ->> 'best_start')::time else s.best_start end,
      best_end   = case when v_apply ? 'best_end' then (v_apply ->> 'best_end')::time else s.best_end end,
      work_days  = case when v_apply ? 'work_days' then sync.work_days(v_apply -> 'work_days') else s.work_days end,
      time_zone  = case when v_apply ? 'time_zone' then v_apply ->> 'time_zone' else s.time_zone end,
      follow_up_time = case when v_apply ? 'follow_up_time' then (v_apply ->> 'follow_up_time')::time else s.follow_up_time end,
      field_edited_at = s.field_edited_at || sync.stamp(v_apply, v_at),
      field_source    = s.field_source || sync.stamp(v_apply, v_src)
    where s.owner_id = v_id;
  end if;
  return v_id;
end;
$$;

-- When follow-up nudges arrive for an owner (09:00 without settings), like sync.owner_time_zone.
create function sync.owner_follow_up_time(p_owner uuid)
returns time
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select s.follow_up_time from public.owner_settings s where s.owner_id = p_owner), time '09:00');
$$;

revoke execute on function sync.owner_follow_up_time(uuid) from public, anon, service_role;

-- S-11: a waiting task is someone else's work; the roll-over leaves it where it is.
create or replace function jobs.rollover_owner(p_owner uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := sync.owner_today(p_owner);
  v_now timestamptz := now();
  v_task record;
  v_change uuid;
  v_count integer := 0;
begin
  for v_task in
    select t.id, t.due_date from public.tasks t
    where t.owner_id = p_owner and t.completed_at is null and t.deleted_at is null
      and t.due_date < v_today
      and t.waiting_for is null
    order by t.due_date, t.id
    for update skip locked
  loop
    update public.tasks t set
      due_date = v_today,
      field_edited_at = t.field_edited_at || jsonb_build_object('due_date', to_jsonb(v_now)),
      field_source = t.field_source || jsonb_build_object('due_date', 'ai')
    where t.id = v_task.id;

    insert into public.ai_changes (owner_id, row_id, field, before, after, model, kind)
    values (p_owner, v_task.id, 'due_date', to_jsonb(v_task.due_date), to_jsonb(v_today), 'rollover', 'applied')
    returning id into v_change;

    insert into public.postponements (owner_id, task_id, from_date, to_date, kind, reason, ai_change_id)
    values (p_owner, v_task.id, v_task.due_date, v_today, 'auto',
            'Moved from ' || to_char(v_task.due_date, 'Dy FMDD Mon') || ' — not done', v_change);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

revoke execute on function jobs.rollover_owner(uuid) from public;

-- S-11: moving a waiting task's due date is the other person's slip, not the owner's.
create or replace function public.record_owner_postponement()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date;
  v_rollover uuid;
begin
  if old.due_date is null or new.due_date is null or new.due_date <= old.due_date
     or coalesce(new.field_source ->> 'due_date', '') <> 'owner'
     or new.waiting_for is not null then
    return null;
  end if;

  -- "Move to…": the task was rolled over today and still sits on the date the roll-over chose.
  -- It replaces the AI's date once; a further move is the owner's own new postponement.
  v_today := sync.owner_today(new.owner_id);
  select p.id into v_rollover
  from public.postponements p
  where p.task_id = new.id
    and p.kind = 'auto'
    and p.to_date = old.due_date
    and p.rescheduled_at is null
    and (p.created_at at time zone sync.owner_time_zone(new.owner_id))::date = v_today
    and not exists (
      select 1 from public.postponements later
      where later.task_id = p.task_id and later.created_at > p.created_at
    )
  order by p.created_at desc
  limit 1;

  if v_rollover is not null then
    update public.postponements set to_date = new.due_date, rescheduled_at = now() where id = v_rollover;
  else
    insert into public.postponements (owner_id, task_id, from_date, to_date, kind)
    values (new.owner_id, new.id, old.due_date, new.due_date, 'owner');
  end if;
  return null;
end;
$$;
