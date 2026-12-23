-- S-24 review fixes (context/changes/habits/reviews/impl-review.md, F1–F4, F6).
--   F2: a schedule entry carries its own daily `target` (1–20), so changing a target applies from
--       today and never re-judges the past. Existing entries get the habit's current target;
--       habits.target stays the latest one, the fallback for an entry without its own.
--   F4: only normalised schedules can be stored (a check), so one malformed schedule written
--       straight through the API can no longer make the per-minute reminders job fail.
--   F1: a check-in is accepted for its edit day −8 … +1 (was −7 … 0), judged in the owner's time
--       zone: a device in another time zone near midnight is a day ahead of or behind the
--       server. The app still offers only today and the 7 days before.
--   F3: sync.habit_standing treats a day as off like the device (src/lib/habits.ts daysOff): a
--       day plan, when there is one, is the owner's latest word; else a closed day's outcome.
--   F6: sync.habit_standing counts only the habit owner's check-ins.

-- --- F2: a target per schedule entry -----------------------------------------------------------

-- One schedule shape as stored, without its day, or null when invalid: {kind: daily} |
-- {kind: weekdays, days: [1..7] (non-empty, sorted, distinct)} | {kind: weekly, per_week: 1..7},
-- each with an optional target 1..20 (an invalid one is dropped). Extra keys are dropped.
create or replace function sync.habit_schedule_shape(entry jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_kind text;
  v_days jsonb;
  v_shape jsonb;
begin
  if entry is null or jsonb_typeof(entry) <> 'object' then
    return null;
  end if;
  v_kind := entry ->> 'kind';
  if v_kind = 'daily' then
    v_shape := jsonb_build_object('kind', 'daily');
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
    if v_days = '[]' then
      return null;
    end if;
    v_shape := jsonb_build_object('kind', 'weekdays', 'days', v_days);
  elsif v_kind = 'weekly' then
    if jsonb_typeof(entry -> 'per_week') = 'number' and (entry ->> 'per_week') ~ '^[1-7]$' then
      v_shape := jsonb_build_object('kind', 'weekly', 'per_week', (entry ->> 'per_week')::integer);
    else
      return null;
    end if;
  else
    return null;
  end if;
  if jsonb_typeof(entry -> 'target') = 'number' and (entry ->> 'target') ~ '^([1-9]|1[0-9]|20)$' then
    v_shape := v_shape || jsonb_build_object('target', (entry ->> 'target')::integer);
  end if;
  return v_shape;
end;
$$;

-- The daily target in force on a day: its schedule entry's (a paused entry's resume), else the
-- habit's own target.
create function sync.habit_target_on(p_schedules jsonb, p_fallback integer, p_day date)
returns integer
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    (select case when e ->> 'kind' = 'paused' then (e -> 'resume' ->> 'target')::integer else (e ->> 'target')::integer end
     from jsonb_array_elements(p_schedules) e
     where (e ->> 'from')::date <= p_day
     order by (e ->> 'from')::date desc
     limit 1),
    p_fallback);
$$;

revoke execute on function sync.habit_target_on(jsonb, integer, date) from public, anon, authenticated, service_role;

-- Existing entries keep judging their days by the target they had: the habit's current one.
update public.habits h
   set schedules = (
     select jsonb_agg(
       case
         when e ->> 'kind' = 'paused' and e ? 'resume' and not (e -> 'resume' ? 'target')
           then jsonb_set(e, '{resume,target}', to_jsonb(h.target::integer))
         when e ->> 'kind' <> 'paused' and not (e ? 'target')
           then e || jsonb_build_object('target', h.target::integer)
         else e
       end order by (e ->> 'from'))
     from jsonb_array_elements(h.schedules) e)
 where exists (
   select 1 from jsonb_array_elements(h.schedules) e
   where (e ->> 'kind' = 'paused' and e ? 'resume' and not (e -> 'resume' ? 'target'))
      or (e ->> 'kind' <> 'paused' and not (e ? 'target')));

-- --- F4: only normalised schedules -------------------------------------------------------------

-- `is not distinct from`: a schedule with no valid entry normalises to null, which must fail too.
alter table public.habits
  add constraint habits_schedules_normalised check (schedules is not distinct from sync.habit_schedules(schedules));

-- --- F1: a day of slack each side of the check-in window ---------------------------------------

create or replace function sync.apply_habit_checkin_change(change jsonb)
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
  -- The edit day, or up to 7 days before it, in the owner's time zone, with a day of slack each
  -- side for a device whose clock is in another time zone.
  v_edit_day := (v_edited at time zone sync.caller_time_zone())::date;
  if v_day > v_edit_day + 1 or v_day < v_edit_day - 8 then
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

-- --- F2, F3, F6: where a habit stands on a day -------------------------------------------------

-- Whether the owner has a day off (S-22): the day plan's say when there is one (un-marking a day
-- off counts), else a closed day's 'off' outcome.
create function sync.habit_day_off(p_owner uuid, p_day date)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select p.day_off from public.day_plans p where p.owner_id = p_owner and p.plan_date = p_day limit 1),
    exists (select 1 from public.plan_days d where d.owner_id = p_owner and d.day = p_day and d.outcome = 'off'));
$$;

revoke execute on function sync.habit_day_off(uuid, date) from public, anon, authenticated, service_role;

-- {name, due, weekly, count, target, week_done, quota} for a habit on a day, or null when the
-- habit does not exist. `due`: the reminder should go (mirrors todayHabit in src/lib/habits.ts).
-- A day is done against the target in force on that day (sync.habit_target_on).
create or replace function sync.habit_standing(p_habit uuid, p_day date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_habit public.habits;
  v_entry jsonb;
  v_off boolean;
  v_count integer;
  v_target integer;
  v_monday date := p_day - (extract(isodow from p_day)::integer - 1);
  v_week_done integer := 0;
  v_off_days integer := 0;
  v_quota integer := 0;
  v_due boolean := false;
begin
  select * into v_habit from public.habits h where h.id = p_habit;
  if not found then
    return null;
  end if;

  select e into v_entry
  from jsonb_array_elements(v_habit.schedules) e
  where (e ->> 'from')::date <= p_day
  order by (e ->> 'from')::date desc
  limit 1;

  v_target := sync.habit_target_on(v_habit.schedules, v_habit.target, p_day);

  select coalesce(c.count, 0) into v_count
  from (select 1) one
  left join public.habit_checkins c on c.habit_id = p_habit and c.owner_id = v_habit.owner_id and c.day = p_day;

  v_off := sync.habit_day_off(v_habit.owner_id, p_day);

  if v_entry ->> 'kind' = 'weekly' then
    select count(*) into v_week_done
    from public.habit_checkins c
    where c.habit_id = p_habit and c.owner_id = v_habit.owner_id
      and c.day between v_monday and p_day
      and c.count >= sync.habit_target_on(v_habit.schedules, v_habit.target, c.day);
    select count(*) into v_off_days
    from generate_series(v_monday, v_monday + 6, interval '1 day') g(d)
    where sync.habit_day_off(v_habit.owner_id, g.d::date);
    v_quota := greatest(0, (v_entry ->> 'per_week')::integer - v_off_days);
  end if;

  if v_habit.deleted_at is null and v_entry is not null and not v_off and v_count < v_target then
    v_due := case v_entry ->> 'kind'
      when 'daily' then true
      when 'weekdays' then (v_entry -> 'days') @> to_jsonb(extract(isodow from p_day)::integer)
      when 'weekly' then v_week_done < v_quota
      else false
    end;
  end if;

  return jsonb_build_object(
    'name', v_habit.name,
    'due', v_due,
    'weekly', v_entry ->> 'kind' = 'weekly',
    'count', v_count,
    'target', v_target,
    'week_done', v_week_done,
    'quota', v_quota
  );
end;
$$;
