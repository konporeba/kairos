-- S-24 phase 1: habits with check-ins and streaks (FR-015). Not destructive: two tables, their
-- sync functions, and apply_changes redefined from 20270117100000_task_attachments.sql with the
-- two new entities (every existing case kept).
--
-- * habits: one row per habit. Its schedule is a dated list (`schedules`): each entry applies
--   from its `from` day until the next entry's. Editing a schedule appends an entry dated today
--   and archiving appends a 'paused' one, so the past is never re-judged. Normalised, not
--   rejected: entries are sorted, one per `from` (the last given wins), invalid ones dropped;
--   only a new habit with no valid entry (or no name) is refused.
-- * habit_checkins: one row per habit and day, on an id every device computes the same
--   (sync.habit_checkin_id mirrors habitCheckinId on the device), so two offline devices
--   checking in on one day write to one row. `count` merges by the later edit (not summed).
--   A check-in may be made for its edit day or up to 7 days before, judged in the owner's time
--   zone against the change's edited_at, not now(): a change queued offline still syncs.
-- * Streaks are worked out on the device (src/lib/habits.ts); the server stores no streak.
-- * Only the owner writes either table; AI tools and the chat have no access ("no tool tokens").

-- --- The check-in id every device and the server agree on --------------------------------------

-- habitCheckinId on the device: stableId of "<owner>|habit_checkin|<habit>|<YYYY-MM-DD>"
-- (sync.weekly_review_id's construction).
create function sync.habit_checkin_id(p_owner uuid, p_habit uuid, p_day date)
returns uuid
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_key text := p_owner::text || '|habit_checkin|' || p_habit::text || '|' || to_char(p_day, 'YYYY-MM-DD');
  v_hex text;
  v_variant text;
begin
  select string_agg(lpad(to_hex(sync.fnv32(v_key, s.seed)), 8, '0'), '' order by s.ord) into v_hex
  from (values (1, 2166136261::bigint), (2, 16777619::bigint), (3, 2654435769::bigint), (4, 2246822507::bigint)) as s(ord, seed);
  v_variant := to_hex(((position(substr(v_hex, 17, 1) in '0123456789abcdef') - 1) & 3) | 8);
  return (substr(v_hex, 1, 8) || '-' || substr(v_hex, 9, 4) || '-4' || substr(v_hex, 14, 3) || '-'
          || v_variant || substr(v_hex, 18, 3) || '-' || substr(v_hex, 21, 12))::uuid;
end;
$$;

revoke execute on function sync.habit_checkin_id(uuid, uuid, date) from public, anon, service_role;
grant execute on function sync.habit_checkin_id(uuid, uuid, date) to authenticated;

-- --- Normalising values ------------------------------------------------------------------------

-- One schedule shape as stored, without its day, or null when invalid: {kind: daily} |
-- {kind: weekdays, days: [1..7] (non-empty, sorted, distinct)} | {kind: weekly, per_week: 1..7}.
-- Extra keys are dropped.
create function sync.habit_schedule_shape(entry jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_kind text;
  v_days jsonb;
begin
  if entry is null or jsonb_typeof(entry) <> 'object' then
    return null;
  end if;
  v_kind := entry ->> 'kind';
  if v_kind = 'daily' then
    return jsonb_build_object('kind', 'daily');
  elsif v_kind = 'weekdays' then
    if jsonb_typeof(entry -> 'days') is distinct from 'array' then
      return null;
    end if;
    select coalesce(jsonb_agg(d order by d), '[]') into v_days
    from (
      select distinct (x #>> '{}')::integer as d
      from jsonb_array_elements(entry -> 'days') x
      where jsonb_typeof(x) = 'number' and (x #>> '{}') ~ '^[1-7]$'
    ) s;
    return case when v_days = '[]' then null else jsonb_build_object('kind', 'weekdays', 'days', v_days) end;
  elsif v_kind = 'weekly' then
    if jsonb_typeof(entry -> 'per_week') = 'number' and (entry ->> 'per_week') ~ '^[1-7]$' then
      return jsonb_build_object('kind', 'weekly', 'per_week', (entry ->> 'per_week')::integer);
    end if;
  end if;
  return null;
end;
$$;

revoke execute on function sync.habit_schedule_shape(jsonb) from public, anon, service_role;
grant execute on function sync.habit_schedule_shape(jsonb) to authenticated;

-- A habit's schedule list as stored, or null when no entry is valid. Each entry is
-- {from: "YYYY-MM-DD"} plus a shape (sync.habit_schedule_shape), or {from, kind: paused} with an
-- optional `resume` shape: the schedule it paused, which Unarchive brings back (kept even when
-- the archive replaced that schedule's own entry the same day). Sorted by from; for a repeated
-- from the last given wins; at most the newest 100 entries.
create function sync.habit_schedules(value jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_entry jsonb;
  v_from date;
  v_shape jsonb;
  v_resume jsonb;
  v_out jsonb := '{}';
  v_result jsonb;
begin
  if value is null or jsonb_typeof(value) <> 'array' then
    return null;
  end if;
  for v_entry in select e from jsonb_array_elements(value) e loop
    continue when jsonb_typeof(v_entry) <> 'object';
    v_from := null;
    if coalesce(v_entry ->> 'from', '') ~ '^\d{4}-\d{2}-\d{2}$' then
      begin
        v_from := (v_entry ->> 'from')::date;
      exception when others then
        v_from := null;
      end;
    end if;
    continue when v_from is null;
    if v_entry ->> 'kind' = 'paused' then
      v_resume := sync.habit_schedule_shape(v_entry -> 'resume');
      v_shape := jsonb_build_object('kind', 'paused')
        || case when v_resume is not null then jsonb_build_object('resume', v_resume) else '{}'::jsonb end;
    else
      v_shape := sync.habit_schedule_shape(v_entry);
    end if;
    continue when v_shape is null;
    v_out := v_out || jsonb_build_object(to_char(v_from, 'YYYY-MM-DD'),
      jsonb_build_object('from', to_char(v_from, 'YYYY-MM-DD')) || v_shape);
  end loop;
  if v_out = '{}' then
    return null;
  end if;
  select jsonb_agg(s.v order by s.k) into v_result
  from (select e.key as k, e.value as v from jsonb_each(v_out) e order by e.key desc limit 100) s;
  return v_result;
end;
$$;

revoke execute on function sync.habit_schedules(jsonb) from public, anon, service_role;
grant execute on function sync.habit_schedules(jsonb) to authenticated;

-- A habit name as stored: trimmed, at most 80 characters; null when empty.
create function sync.habit_name(value jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(left(sync.trim_name(coalesce(value #>> '{}', '')), 80), '')
  where jsonb_typeof(value) = 'string'
$$;

revoke execute on function sync.habit_name(jsonb) from public, anon, service_role;
grant execute on function sync.habit_name(jsonb) to authenticated;

-- A whole number in lo..hi, else null.
create function sync.int_in(value jsonb, lo integer, hi integer)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case
    when jsonb_typeof(value) = 'number' and (value #>> '{}') ~ '^-?\d+$'
         and (value #>> '{}')::numeric between lo and hi
      then (value #>> '{}')::integer
  end
$$;

revoke execute on function sync.int_in(jsonb, integer, integer) from public, anon, service_role;
grant execute on function sync.int_in(jsonb, integer, integer) to authenticated;

-- A time of day ("HH:MM" or "HH:MM:SS"), else null.
create function sync.time_or_null(value jsonb)
returns time
language plpgsql
immutable
set search_path = ''
as $$
begin
  if jsonb_typeof(value) is distinct from 'string' or (value #>> '{}') !~ '^\d{2}:\d{2}(:\d{2})?$' then
    return null;
  end if;
  return (value #>> '{}')::time;
exception when others then
  return null;
end;
$$;

revoke execute on function sync.time_or_null(jsonb) from public, anon, service_role;
grant execute on function sync.time_or_null(jsonb) to authenticated;

-- --- habits ------------------------------------------------------------------------------------

create table public.habits (
  id uuid primary key,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  -- Check-ins a day needs to count as done (1 = a single tap).
  target smallint not null default 1 check (target between 1 and 20),
  reminder_time time,
  schedules jsonb not null check (jsonb_typeof(schedules) = 'array' and jsonb_array_length(schedules) > 0),
  sort_order integer not null default 0,
  deleted_at timestamptz,
  field_edited_at jsonb not null default '{}',
  field_source jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table public.habits is 'Habits the owner tracks (S-24). Streaks are worked out on the device from habit_checkins.';
comment on column public.habits.schedules is 'Dated schedule list, sorted by from: [{from, kind: daily|weekdays|weekly|paused, days?, per_week?, resume?}]. Each entry applies from its day until the next; the latest paused = archived; a paused entry''s resume is the schedule Unarchive brings back.';
comment on column public.habits.reminder_time is 'Local time of the optional reminder push on due days still undone (S-24 phase 4).';

create index habits_owner_updated_at_idx on public.habits (owner_id, updated_at);

create trigger habits_set_updated_at before update on public.habits
  for each row execute function public.set_updated_at();

alter table public.habits enable row level security;
create policy "owner can read own habits" on public.habits for select to authenticated
  using (owner_id = (select auth.uid()));
create policy "owner can insert own habits" on public.habits for insert to authenticated
  with check (owner_id = (select auth.uid()));
create policy "owner can update own habits" on public.habits for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "no tool tokens" on public.habits as restrictive for all to authenticated
  using (not (select sync.is_tool_token())) with check (not (select sync.is_tool_token()));

-- No delete: a deleted habit is soft-deleted (deleted_at) and keeps its history.
revoke all on public.habits from anon, authenticated;
grant select on public.habits to authenticated;
grant insert (id, name, target, reminder_time, schedules, sort_order, deleted_at, field_edited_at, field_source)
  on public.habits to authenticated;
grant update (name, target, reminder_time, schedules, sort_order, deleted_at, field_edited_at, field_source)
  on public.habits to authenticated;

-- --- habit_checkins ----------------------------------------------------------------------------

create table public.habit_checkins (
  id uuid primary key,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  habit_id uuid not null references public.habits (id) on delete cascade,
  day date not null,
  -- Check-ins that day; done when count >= the habit's target. 0 = undone.
  count smallint not null default 1 check (count between 0 and 99),
  field_edited_at jsonb not null default '{}',
  field_source jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (habit_id, day)
);
comment on table public.habit_checkins is 'One row per habit and day (S-24), on the shared id sync.habit_checkin_id; count merges by the later edit.';

create index habit_checkins_owner_updated_at_idx on public.habit_checkins (owner_id, updated_at);

create trigger habit_checkins_set_updated_at before update on public.habit_checkins
  for each row execute function public.set_updated_at();

alter table public.habit_checkins enable row level security;
create policy "owner can read own habit check-ins" on public.habit_checkins for select to authenticated
  using (owner_id = (select auth.uid()));
create policy "owner can insert own habit check-ins" on public.habit_checkins for insert to authenticated
  with check (owner_id = (select auth.uid()));
create policy "owner can update own habit check-ins" on public.habit_checkins for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "no tool tokens" on public.habit_checkins as restrictive for all to authenticated
  using (not (select sync.is_tool_token())) with check (not (select sync.is_tool_token()));

-- No delete: undoing a check-in sets count to 0. A check-in's habit and day never change.
revoke all on public.habit_checkins from anon, authenticated;
grant select on public.habit_checkins to authenticated;
grant insert (id, habit_id, day, count, field_edited_at, field_source) on public.habit_checkins to authenticated;
grant update (count, field_edited_at, field_source) on public.habit_checkins to authenticated;

-- --- Sync: habits ------------------------------------------------------------------------------

create function sync.apply_habit_change(change jsonb)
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
  v_row public.habits;
  v_apply jsonb;
  v_name text;
  v_schedules jsonb;
begin
  perform sync.check_change(change, array['name', 'target', 'reminder_time', 'schedules', 'sort_order', 'deleted_at'], 'habit');
  if coalesce(change ->> 'source', 'owner') <> 'owner' then
    raise exception 'only the owner changes habits' using errcode = '42501';
  end if;

  select * into v_row from public.habits h where h.id = v_id for update;
  if not found then
    v_name := sync.habit_name(v_fields -> 'name');
    v_schedules := sync.habit_schedules(v_fields -> 'schedules');
    if v_name is null or v_schedules is null then
      raise exception 'a new habit needs a name and a valid schedule' using errcode = '22023';
    end if;
    -- owner_id comes from its default, auth.uid().
    insert into public.habits (id, name, target, reminder_time, schedules, sort_order, deleted_at, field_edited_at, field_source)
    values (
      v_id, v_name,
      coalesce(sync.int_in(v_fields -> 'target', 1, 20), 1),
      sync.time_or_null(v_fields -> 'reminder_time'),
      v_schedules,
      coalesce(sync.int_in(v_fields -> 'sort_order', -1000000000, 1000000000), 0),
      case when v_fields ->> 'deleted_at' is not null then (v_fields ->> 'deleted_at')::timestamptz end,
      sync.stamp(v_fields, v_at), sync.stamp(v_fields, v_src)
    );
    return v_id;
  end if;

  v_apply := sync.winning_fields(change, v_row.field_edited_at, v_row.field_source);
  -- Invalid values leave the field as it is (normalised, never rejected).
  if v_apply ? 'name' and sync.habit_name(v_apply -> 'name') is null then
    v_apply := v_apply - 'name';
  end if;
  if v_apply ? 'target' and sync.int_in(v_apply -> 'target', 1, 20) is null then
    v_apply := v_apply - 'target';
  end if;
  if v_apply ? 'reminder_time' and v_apply ->> 'reminder_time' is not null
     and sync.time_or_null(v_apply -> 'reminder_time') is null then
    v_apply := v_apply - 'reminder_time';
  end if;
  if v_apply ? 'schedules' and sync.habit_schedules(v_apply -> 'schedules') is null then
    v_apply := v_apply - 'schedules';
  end if;
  if v_apply ? 'sort_order' and sync.int_in(v_apply -> 'sort_order', -1000000000, 1000000000) is null then
    v_apply := v_apply - 'sort_order';
  end if;

  if v_apply <> '{}' then
    update public.habits h set
      name          = case when v_apply ? 'name' then sync.habit_name(v_apply -> 'name') else h.name end,
      target        = case when v_apply ? 'target' then sync.int_in(v_apply -> 'target', 1, 20) else h.target end,
      reminder_time = case when v_apply ? 'reminder_time' then sync.time_or_null(v_apply -> 'reminder_time') else h.reminder_time end,
      schedules     = case when v_apply ? 'schedules' then sync.habit_schedules(v_apply -> 'schedules') else h.schedules end,
      sort_order    = case when v_apply ? 'sort_order' then sync.int_in(v_apply -> 'sort_order', -1000000000, 1000000000) else h.sort_order end,
      deleted_at    = case when v_apply ? 'deleted_at' then (v_apply ->> 'deleted_at')::timestamptz else h.deleted_at end,
      field_edited_at = h.field_edited_at || sync.stamp(v_apply, v_at),
      field_source    = h.field_source || sync.stamp(v_apply, v_src)
    where h.id = v_id;
  end if;
  return v_id;
end;
$$;

revoke execute on function sync.apply_habit_change(jsonb) from public, anon, service_role;
grant execute on function sync.apply_habit_change(jsonb) to authenticated;

-- --- Sync: check-ins ---------------------------------------------------------------------------

create function sync.apply_habit_checkin_change(change jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid := (change ->> 'row_id')::uuid;
  v_fields jsonb := change -> 'fields';
  v_edited timestamptz := (change ->> 'edited_at')::timestamptz;
  v_at jsonb := to_jsonb((change ->> 'edited_at')::timestamptz);
  v_src jsonb := to_jsonb(coalesce(change ->> 'source', 'owner'));
  v_row public.habit_checkins;
  v_habit public.habits;
  v_habit_id uuid;
  v_day date;
  v_edit_day date;
  v_apply jsonb;
  v_count integer;
begin
  perform sync.check_change(change, array['habit_id', 'day', 'count'], 'habit check-in');
  if coalesce(change ->> 'source', 'owner') <> 'owner' then
    raise exception 'only the owner checks in habits' using errcode = '42501';
  end if;

  select * into v_row from public.habit_checkins c where c.id = v_id for update;
  if found then
    if v_fields ? 'habit_id' and sync.uuid_or_null(v_fields ->> 'habit_id') is distinct from v_row.habit_id then
      raise exception 'a check-in''s habit cannot change' using errcode = '22023';
    end if;
    if v_fields ? 'day' and v_fields ->> 'day' is distinct from to_char(v_row.day, 'YYYY-MM-DD') then
      raise exception 'a check-in''s day cannot change' using errcode = '22023';
    end if;
    v_habit_id := v_row.habit_id;
    v_day := v_row.day;
  else
    v_habit_id := sync.uuid_or_null(v_fields ->> 'habit_id');
    if v_habit_id is null or coalesce(v_fields ->> 'day', '') !~ '^\d{4}-\d{2}-\d{2}$' then
      raise exception 'a new check-in needs habit_id and day' using errcode = '22023';
    end if;
    v_day := (v_fields ->> 'day')::date;
    if v_id is distinct from sync.habit_checkin_id(auth.uid(), v_habit_id, v_day) then
      raise exception 'a check-in''s id must be the shared id of its owner, habit and day' using errcode = '22023';
    end if;
  end if;

  -- The owner's own live habit (RLS hides other owners' habits).
  select * into v_habit from public.habits h where h.id = v_habit_id;
  if not found then
    raise exception 'check-ins are only for your own habits' using errcode = '42501';
  end if;
  if v_habit.deleted_at is not null then
    raise exception 'a deleted habit takes no check-ins' using errcode = '22023';
  end if;
  if v_day < (v_habit.schedules -> 0 ->> 'from')::date then
    raise exception 'a check-in cannot be before the habit starts' using errcode = '22023';
  end if;
  -- The edit day, or up to 7 days before it, in the owner's time zone.
  v_edit_day := (v_edited at time zone sync.caller_time_zone())::date;
  if v_day > v_edit_day or v_day < v_edit_day - 7 then
    raise exception 'a check-in can only be made for its day or the 7 days after' using errcode = '22023';
  end if;

  if v_row.id is null then
    v_count := coalesce(sync.int_in(v_fields -> 'count', 0, 99), 1);
    -- owner_id comes from its default, auth.uid().
    insert into public.habit_checkins (id, habit_id, day, count, field_edited_at, field_source)
    values (v_id, v_habit_id, v_day, v_count, sync.stamp(v_fields, v_at), sync.stamp(v_fields, v_src));
    return v_id;
  end if;

  v_apply := sync.winning_fields(change, v_row.field_edited_at, v_row.field_source) - 'habit_id' - 'day';
  if v_apply ? 'count' and sync.int_in(v_apply -> 'count', -1000, 1000) is null then
    v_apply := v_apply - 'count';
  end if;
  if v_apply <> '{}' then
    update public.habit_checkins c set
      count = least(99, greatest(0, sync.int_in(v_apply -> 'count', -1000, 1000))),
      field_edited_at = c.field_edited_at || sync.stamp(v_apply, v_at),
      field_source    = c.field_source || sync.stamp(v_apply, v_src)
    where c.id = v_id;
  end if;
  return v_id;
end;
$$;

revoke execute on function sync.apply_habit_checkin_change(jsonb) from public, anon, service_role;
grant execute on function sync.apply_habit_checkin_change(jsonb) to authenticated;

-- --- The one write entry point, now with habits ------------------------------------------------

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
  v_entry_ids uuid[] := '{}';
  v_share_ids uuid[] := '{}';
  v_goal_ids uuid[] := '{}';
  v_project_ids uuid[] := '{}';
  v_review_ids uuid[] := '{}';
  v_attachment_ids uuid[] := '{}';
  v_habit_ids uuid[] := '{}';
  v_checkin_ids uuid[] := '{}';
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
      when 'time_entry' then v_entry_ids := v_entry_ids || sync.apply_time_entry_change(change);
      when 'ready_by_share' then v_share_ids := v_share_ids || sync.apply_ready_by_share_change(change);
      when 'goal' then v_goal_ids := v_goal_ids || sync.apply_goal_change(change);
      when 'project' then v_project_ids := v_project_ids || sync.apply_project_change(change);
      when 'weekly_review' then v_review_ids := v_review_ids || sync.apply_weekly_review_change(change);
      when 'task_attachment' then v_attachment_ids := v_attachment_ids || sync.apply_task_attachment_change(change);
      when 'habit' then v_habit_ids := v_habit_ids || sync.apply_habit_change(change);
      when 'habit_checkin' then v_checkin_ids := v_checkin_ids || sync.apply_habit_checkin_change(change);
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
    'meeting_note', coalesce((select jsonb_agg(to_jsonb(n)) from public.meeting_notes n where n.id = any (v_note_ids)), '[]'),
    -- The closed-elsewhere runs come back with the next incremental fetch (their updated_at moved).
    'time_entry', coalesce((select jsonb_agg(to_jsonb(e)) from public.time_entries e where e.id = any (v_entry_ids)), '[]'),
    'ready_by_share', coalesce((select jsonb_agg(to_jsonb(r)) from public.ready_by_shares r where r.id = any (v_share_ids)), '[]'),
    'goal', coalesce((select jsonb_agg(to_jsonb(g)) from public.goals g where g.id = any (v_goal_ids)), '[]'),
    -- A project whose last completion moved because of a task comes back with the next fetch.
    'project', coalesce((select jsonb_agg(to_jsonb(p)) from public.projects p where p.id = any (v_project_ids)), '[]'),
    'weekly_review', coalesce((select jsonb_agg(to_jsonb(w)) from public.weekly_reviews w where w.id = any (v_review_ids)), '[]'),
    'task_attachment', coalesce((select jsonb_agg(to_jsonb(a)) from public.task_attachments a where a.id = any (v_attachment_ids)), '[]'),
    'habit', coalesce((select jsonb_agg(to_jsonb(h)) from public.habits h where h.id = any (v_habit_ids)), '[]'),
    'habit_checkin', coalesce((select jsonb_agg(to_jsonb(c)) from public.habit_checkins c where c.id = any (v_checkin_ids)), '[]')
  );
end;
$$;
