-- S-12 phase 2: meeting notes and the tasks made from them (FR-004).
--
-- * public.meeting_notes: one row per meeting read from Wispr Flow (or pasted, phase 4), saved
--   before any AI step, so the stored summary is the capture. A Wispr meeting is read once:
--   unique (owner_id, wispr_meeting_id). Status columns are written by the server only; the
--   owner reads every row (writes to paste rows come with the apply_changes entity in phase 3).
-- * tasks.meeting_note_id / tasks.source_quote: where a task came from and the words it came
--   from. The owner may set them through apply_task_change (phase 4 creates tasks with them).
-- * public.import_meeting_tasks: the service role's one way to create meeting tasks, in one
--   transaction keyed by the meeting note (a retried or concurrent run creates nothing twice).
--   Unlike the sync path it may set waiting-for: an item another person owes becomes a waiting
--   task, with the manual follow-up rule. Every task is logged in ai_changes (field 'created')
--   so it can be undone; unsure items get a 'keep' suggestion, unclear owners a 'waiting_for' one.
-- * public.fail_meeting_note: a failed read is retried 10 minutes later; at the third failure a
--   task "Go through action items: …" links to the stored summary, so nothing is lost.
-- * public.claim_meeting_notes: reserves pending notes for one run for 3 minutes.
-- * sync.default_follow_up gains an owner parameter for the service role (default: the caller).
-- * public.wispr_connections gains owner_name (to recognise the owner in meetings others shared)
--   and failures (one transient Wispr error is not a failed run; two in a row are).
-- Additive: one table, four columns, new functions, sync.apply_task_change redefined (from
-- 20261228090000) and sync.default_follow_up replaced by a version with a defaulted parameter.

-- --- Meeting notes ---------------------------------------------------------------------------

create table public.meeting_notes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  origin text not null check (origin in ('wispr', 'paste')),
  wispr_meeting_id text,
  -- Another person's meeting shared with the owner: only items naming the owner are imported.
  shared boolean not null default false,
  title text not null check (length(btrim(title)) between 1 and 300),
  started_at timestamptz not null,
  ended_at timestamptz,
  -- [{name, relationship}]: names only, never emails.
  attendees jsonb not null default '[]' check (jsonb_typeof(attendees) = 'array'),
  -- Wispr's summary (its "Next Steps" hold the action items), or the pasted text.
  summary text not null default '',
  -- The owner's own notes and to-dos on the meeting.
  notes text not null default '',
  share_link text,
  status text not null default 'pending' check (status in ('pending', 'done', 'failed')),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz,
  claimed_at timestamptz,
  last_error text,
  processed_at timestamptz,
  field_edited_at jsonb not null default '{}',
  field_source jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint meeting_notes_size_check check (octet_length(summary) + octet_length(notes) <= 204800),
  constraint meeting_notes_wispr_id_check check ((origin = 'wispr') = (wispr_meeting_id is not null)),
  constraint meeting_notes_wispr_unique unique (owner_id, wispr_meeting_id)
);

comment on table public.meeting_notes is 'Meetings read from Wispr Flow or pasted (S-12), saved before the AI reads their action items. Status columns are server-written.';

create index meeting_notes_owner_updated_at_idx on public.meeting_notes (owner_id, updated_at);
create index meeting_notes_pending_idx on public.meeting_notes (owner_id, created_at) where status = 'pending';

create trigger meeting_notes_set_updated_at before update on public.meeting_notes
  for each row execute function public.set_updated_at();

alter table public.meeting_notes enable row level security;

create policy "owner can read own meeting notes" on public.meeting_notes for select to authenticated
  using (owner_id = (select auth.uid()));

revoke all on public.meeting_notes from anon, authenticated;
grant select on public.meeting_notes to authenticated;

-- --- Task source -------------------------------------------------------------------------------

alter table public.tasks
  add column meeting_note_id uuid references public.meeting_notes (id) on delete set null,
  add column source_quote text
    constraint tasks_source_quote_check check (source_quote is null or length(source_quote) between 1 and 500);

comment on column public.tasks.meeting_note_id is 'The meeting note this task came from (S-12); null for other captures.';
comment on column public.tasks.source_quote is 'The words in the meeting notes this task came from (S-12), at most 500 characters.';

create index tasks_meeting_note_idx on public.tasks (meeting_note_id) where meeting_note_id is not null;

grant update (meeting_note_id, source_quote) on public.tasks to authenticated;

-- One of the caller's own meeting notes, else null (RLS hides other owners' notes; the device
-- must not link a task to a note it cannot see).
create function sync.own_meeting_note(value jsonb)
returns uuid
language sql
stable
security invoker
set search_path = ''
as $$
  select m.id from public.meeting_notes m
  where jsonb_typeof(value) = 'string' and m.id = sync.uuid_or_null(value #>> '{}')
$$;

-- A quote as stored: trimmed, cut to 500; empty = none. Cleaned, never refused.
create function sync.source_quote(value jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(btrim(left(btrim(value #>> '{}'), 500)), '')
  where jsonb_typeof(value) = 'string'
$$;

revoke execute on function sync.own_meeting_note(jsonb) from public, anon;
revoke execute on function sync.source_quote(jsonb) from public, anon;
grant execute on function sync.own_meeting_note(jsonb) to authenticated, service_role;
grant execute on function sync.source_quote(jsonb) to authenticated, service_role;

-- --- The default follow-up, for any owner ------------------------------------------------------

-- 3 days from the owner's today, or the due date when sooner, never before today. A signed-in
-- caller always gets their own today; p_owner is for the service role, which has no auth.uid().
drop function sync.default_follow_up(date);
create function sync.default_follow_up(p_due date, p_owner uuid default null)
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select least(d.today + 3, greatest(coalesce(p_due, d.today + 3), d.today))
  from (select sync.owner_today(coalesce(auth.uid(), p_owner)) as today) d
$$;

revoke execute on function sync.default_follow_up(date, uuid) from public, anon;
grant execute on function sync.default_follow_up(date, uuid) to authenticated, service_role;

-- --- Owner changes: the two new task fields ------------------------------------------------------

-- Redefined from 20261228090000_waiting_for.sql: adds meeting_note_id and source_quote.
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
    'meeting_note_id', 'source_quote'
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
      meeting_note_id, source_quote,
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
      field_edited_at = t.field_edited_at
        || (select jsonb_object_agg(k, to_jsonb(v_edited_at)) from jsonb_object_keys(v_apply) as k),
      field_source = t.field_source
        || (select jsonb_object_agg(k, to_jsonb(v_source)) from jsonb_object_keys(v_apply) as k)
    where t.id = v_id;
  end if;
  return v_id;
end;
$$;

-- --- Wispr connection: owner name and transient failures ---------------------------------------

alter table public.wispr_connections
  add column owner_name text check (owner_name is null or length(owner_name) between 1 and 200),
  add column failures integer not null default 0 check (failures >= 0);

comment on column public.wispr_connections.owner_name is 'The owner''s name in Wispr (from a meeting''s participants), to recognise them in meetings others shared.';
comment on column public.wispr_connections.failures is 'Wispr checks that failed in a row (not sign-in expiry); one is not a failed run, two are.';

-- A successful check of Wispr: when, and the meeting start time the next search can start from.
create function public.wispr_checked(p_owner uuid, p_through timestamptz, p_owner_name text default null)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.wispr_connections w set
    checked_at = now(),
    checked_through = p_through,
    owner_name = coalesce(nullif(btrim(left(p_owner_name, 200)), ''), w.owner_name),
    failures = 0,
    last_error = null
  where w.owner_id = p_owner and w.status = 'connected';
$$;

-- A failed check (Wispr unreachable or erroring); returns the failures in a row.
create function public.wispr_check_failed(p_owner uuid, p_error text)
returns integer
language sql
security definer
set search_path = ''
as $$
  update public.wispr_connections w set
    failures = w.failures + 1,
    last_error = left(p_error, 500)
  where w.owner_id = p_owner
  returning w.failures;
$$;

-- --- Import -------------------------------------------------------------------------------------

-- A real date from "YYYY-MM-DD", else null (never an error: a bad date from the AI is dropped).
create function sync.date_or_null(value text)
returns date
language plpgsql
immutable
set search_path = ''
as $$
begin
  if value is null or value !~ '^\d{4}-\d{2}-\d{2}$' then
    return null;
  end if;
  return value::date;
exception when others then
  return null;
end;
$$;

revoke execute on function sync.date_or_null(text) from public, anon, authenticated;

-- Creates the tasks for one meeting note's action items, once. p_items: [{title, quote, owner
-- ('me'|'other'|'unclear'), person, due_date, confidence}]. 'other' needs a person (else it is
-- 'unclear') and becomes a waiting task with the manual follow-up rule. Every task gets a
-- 'created' log row; confidence below 0.67 adds a 'keep' suggestion, 'unclear' a 'waiting_for'
-- suggestion (the first person named, or none). Returns the tasks created; 0 when the note was
-- already imported.
create function public.import_meeting_tasks(p_owner uuid, p_meeting_note uuid, p_items jsonb, p_model text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_note public.meeting_notes;
  v_now timestamptz := now();
  v_at jsonb := to_jsonb(now());
  v_item jsonb;
  v_title text;
  v_quote text;
  v_class text;
  v_person text;
  v_due date;
  v_conf numeric;
  v_waiting text;
  v_id uuid;
  v_fields text[];
  v_count integer := 0;
begin
  if jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'p_items must be an array' using errcode = '22023';
  end if;

  select * into v_note from public.meeting_notes m
  where m.id = p_meeting_note and m.owner_id = p_owner
  for update;
  if not found then
    raise exception 'no meeting note % for this owner', p_meeting_note using errcode = 'P0002';
  end if;
  if v_note.status = 'done' then
    return 0;
  end if;

  for v_item in select e from jsonb_array_elements(p_items) e loop
    continue when jsonb_typeof(v_item) <> 'object';
    v_title := nullif(btrim(left(btrim(coalesce(v_item ->> 'title', '')), 500)), '');
    continue when v_title is null;
    v_quote := sync.source_quote(v_item -> 'quote');
    v_class := case when v_item ->> 'owner' in ('me', 'other', 'unclear') then v_item ->> 'owner' else 'unclear' end;
    v_person := sync.waiting_name(v_item -> 'person');
    if v_class = 'other' and v_person is null then
      v_class := 'unclear';
    end if;
    v_due := sync.date_or_null(v_item ->> 'due_date');
    v_conf := case when jsonb_typeof(v_item -> 'confidence') = 'number'
                   then least(1, greatest(0, (v_item ->> 'confidence')::numeric)) end;
    v_waiting := case when v_class = 'other' then v_person end;
    v_id := gen_random_uuid();
    v_fields := array['title', 'raw_input', 'captured_at', 'meeting_note_id']
      || case when v_quote is not null then array['source_quote'] else '{}'::text[] end
      || case when v_due is not null then array['due_date'] else '{}'::text[] end
      || case when v_waiting is not null then array['waiting_for', 'follow_up_on'] else '{}'::text[] end;

    insert into public.tasks (
      id, owner_id, title, raw_input, due_date, captured_at, waiting_for, follow_up_on,
      meeting_note_id, source_quote, field_edited_at, field_source
    ) values (
      v_id, p_owner, v_title, coalesce(v_quote, v_title), v_due, v_now, v_waiting,
      case when v_waiting is not null then sync.default_follow_up(v_due, p_owner) end,
      p_meeting_note, v_quote,
      (select jsonb_object_agg(f, v_at) from unnest(v_fields) f),
      (select jsonb_object_agg(f, '"ai"'::jsonb) from unnest(v_fields) f)
    );

    insert into public.ai_changes (owner_id, row_id, field, before, after, confidence, model, kind, batch_id)
    values (p_owner, v_id, 'created', null,
            jsonb_build_object('title', v_title, 'due_date', v_due, 'waiting_for', v_waiting),
            v_conf, p_model, 'applied', p_meeting_note);

    if v_conf is not null and v_conf < 0.67 then
      insert into public.ai_changes (owner_id, row_id, field, before, after, confidence, model, kind, batch_id)
      values (p_owner, v_id, 'keep', null, 'true'::jsonb, v_conf, p_model, 'suggested', p_meeting_note);
    end if;

    if v_class = 'unclear' then
      insert into public.ai_changes (owner_id, row_id, field, before, after, confidence, model, kind, batch_id)
      values (p_owner, v_id, 'waiting_for', 'null'::jsonb, coalesce(to_jsonb(v_person), 'null'::jsonb),
              v_conf, p_model, 'suggested', p_meeting_note);
    end if;

    v_count := v_count + 1;
  end loop;

  update public.meeting_notes m set
    status = 'done',
    processed_at = now(),
    claimed_at = null,
    last_error = null
  where m.id = p_meeting_note;
  return v_count;
end;
$$;

-- One failed read of a pending note: retried 10 minutes later. At the third failure the note
-- is given up on and one task "Go through action items: <title> (<d Mon>)", due today and
-- linked to the note, is created instead. Returns true when that task was created.
create function public.fail_meeting_note(p_owner uuid, p_meeting_note uuid, p_error text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_note public.meeting_notes;
  v_title text;
  v_id uuid := gen_random_uuid();
  v_at jsonb := to_jsonb(now());
  v_fields constant text[] := array['title', 'raw_input', 'captured_at', 'due_date', 'meeting_note_id'];
begin
  select * into v_note from public.meeting_notes m
  where m.id = p_meeting_note and m.owner_id = p_owner
  for update;
  if not found or v_note.status <> 'pending' then
    return false;
  end if;

  if v_note.attempts + 1 < 3 then
    update public.meeting_notes m set
      attempts = m.attempts + 1,
      next_attempt_at = now() + interval '10 minutes',
      claimed_at = null,
      last_error = left(p_error, 500)
    where m.id = p_meeting_note;
    return false;
  end if;

  v_title := 'Go through action items: ' || btrim(left(v_note.title, 200)) || ' ('
    || to_char((v_note.started_at at time zone sync.owner_time_zone(p_owner))::date, 'FMDD Mon') || ')';

  insert into public.tasks (id, owner_id, title, raw_input, due_date, captured_at, meeting_note_id, field_edited_at, field_source)
  values (
    v_id, p_owner, v_title, v_title, sync.owner_today(p_owner), now(), p_meeting_note,
    (select jsonb_object_agg(f, v_at) from unnest(v_fields) f),
    (select jsonb_object_agg(f, '"ai"'::jsonb) from unnest(v_fields) f)
  );

  insert into public.ai_changes (owner_id, row_id, field, before, after, model, kind, batch_id)
  values (p_owner, v_id, 'created', null,
          jsonb_build_object('title', v_title, 'due_date', sync.owner_today(p_owner), 'waiting_for', null),
          'meeting-fallback', 'applied', p_meeting_note);

  update public.meeting_notes m set
    status = 'failed',
    attempts = m.attempts + 1,
    next_attempt_at = null,
    claimed_at = null,
    processed_at = now(),
    last_error = left(p_error, 500)
  where m.id = p_meeting_note;
  return true;
end;
$$;

-- Reserves up to p_limit pending notes of p_owner whose retry time has come (oldest first) for
-- one run, for 3 minutes (longer than a 150 s run). p_ids limits it to those notes.
create function public.claim_meeting_notes(p_owner uuid, p_limit integer default 5, p_ids uuid[] default null)
returns setof public.meeting_notes
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
    update public.meeting_notes m set claimed_at = now()
    where m.id in (
      select c.id from public.meeting_notes c
      where c.owner_id = p_owner
        and c.status = 'pending'
        and (p_ids is null or c.id = any (p_ids))
        and (c.next_attempt_at is null or c.next_attempt_at <= now())
        and (c.claimed_at is null or c.claimed_at < now() - interval '3 minutes')
      order by c.created_at
      limit greatest(p_limit, 0)
      for update skip locked
    )
    returning m.*;
end;
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.wispr_checked(uuid, timestamptz, text)',
    'public.wispr_check_failed(uuid, text)',
    'public.import_meeting_tasks(uuid, uuid, jsonb, text)',
    'public.fail_meeting_note(uuid, uuid, text)',
    'public.claim_meeting_notes(uuid, integer, uuid[])'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end;
$$;
