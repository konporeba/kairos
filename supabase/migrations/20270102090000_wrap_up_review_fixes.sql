-- S-22 review fixes.
--
-- F1: "Move to…" replaces the roll-over that moved the task to today, whenever that roll-over
-- ran. The roll-over now also runs on rest days (Saturday moves Friday's task to Monday), so
-- "created today" no longer finds it on Monday; match the device's rule instead
-- (src/lib/postponements.ts todaysRollover): the newest postponement is an unmoved roll-over
-- whose target is the task's due date, and that date is today. On a work day both rules pick
-- the same row.
--
-- F5: the wrap-up leaves an undated task alone when the owner cleared its start date, as the
-- overnight carry (jobs.close_owner_days) does.
--
-- F6: see jobs.close_owner_days below.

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
  if coalesce(current_setting('kairos.wrap_up', true), '') = 'on' then
    return null;
  end if;
  if old.due_date is null or new.due_date is null or new.due_date <= old.due_date
     or coalesce(new.field_source ->> 'due_date', '') <> 'owner'
     or new.waiting_for is not null or old.waiting_for is not null then
    return null;
  end if;

  -- "Move to…": the task still sits on today, the date a roll-over chose for it (on its day or
  -- over a weekend). It replaces the AI's date once; a further move is the owner's own new
  -- postponement.
  v_today := sync.owner_today(new.owner_id);
  if old.due_date = v_today then
    select p.id into v_rollover
    from public.postponements p
    where p.task_id = new.id
      and p.kind = 'auto'
      and p.to_date = old.due_date
      and p.rescheduled_at is null
      and not exists (
        select 1 from public.postponements later
        where later.task_id = p.task_id and later.created_at > p.created_at
      )
    order by p.created_at desc
    limit 1;
  end if;

  if v_rollover is not null then
    update public.postponements set to_date = new.due_date, rescheduled_at = now() where id = v_rollover;
  else
    insert into public.postponements (owner_id, task_id, from_date, to_date, kind)
    values (new.owner_id, new.id, old.due_date, new.due_date, 'owner');
  end if;
  return null;
end;
$$;

-- The wrap-up of one day: moves the listed tasks that are still eligible to the next work day,
-- as the signed-in owner's own edits. Eligible: open, live, not waiting, and either due on or
-- before the day (→ due date, one owner postponement each) or undated, unstarted and captured
-- that day (→ start date), unless the owner cleared its start date. A task the roll-over already
-- moved past the day is skipped, so a wrap-up synced late never counts twice. Returns how many tasks moved.
create or replace function sync.wrap_up(p_plan_date date, p_ids uuid[], p_at timestamptz)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := auth.uid();
  v_tz text;
  v_target date;
  v_task record;
  v_count integer := 0;
begin
  if v_owner is null or p_ids is null or cardinality(p_ids) = 0 then
    return 0;
  end if;
  v_tz := sync.owner_time_zone(v_owner);
  v_target := sync.next_work_day(v_owner, greatest(p_plan_date + 1, sync.owner_today(v_owner)));

  perform set_config('kairos.wrap_up', 'on', true);
  for v_task in
    select t.id, t.due_date, t.start_date, t.captured_at from public.tasks t
    where t.owner_id = v_owner and t.id = any (p_ids)
      and t.completed_at is null and t.deleted_at is null and t.waiting_for is null
      and (
        t.due_date <= p_plan_date
        or (t.due_date is null and t.start_date is null
            and coalesce(t.field_source ->> 'start_date', '') <> 'owner'
            and (t.captured_at at time zone v_tz)::date = p_plan_date)
      )
    order by t.id
    for update
  loop
    if v_task.due_date is not null then
      update public.tasks t set
        due_date = v_target,
        field_edited_at = t.field_edited_at || jsonb_build_object('due_date', to_jsonb(p_at)),
        field_source = t.field_source || jsonb_build_object('due_date', 'owner')
      where t.id = v_task.id;
      insert into public.postponements (owner_id, task_id, from_date, to_date, kind, reason)
      values (v_owner, v_task.id, v_task.due_date, v_target, 'owner',
              'Wrap-up: moved to ' || to_char(v_target, 'Dy FMDD Mon'));
    else
      update public.tasks t set
        start_date = v_target,
        field_edited_at = t.field_edited_at || jsonb_build_object('start_date', to_jsonb(p_at)),
        field_source = t.field_source || jsonb_build_object('start_date', 'owner')
      where t.id = v_task.id;
    end if;
    v_count := v_count + 1;
  end loop;
  perform set_config('kairos.wrap_up', 'off', true);
  return v_count;
end;
$$;

revoke execute on function sync.wrap_up(date, uuid[], timestamptz) from public, anon, service_role;
grant execute on function sync.wrap_up(date, uuid[], timestamptz) to authenticated;

-- F6: the first close (no closed day yet) scores yesterday only when its approved plan recorded
-- planned tasks. A plan approved before this release has empty sets and would otherwise count
-- as "approved with nothing planned" = a hit nobody earned. Body otherwise as in
-- 20270101090000_wrap_up_and_streaks.sql.
create or replace function jobs.close_owner_days(p_owner uuid, p_today date default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := coalesce(p_today, sync.owner_today(p_owner));
  v_tz text := sync.owner_time_zone(p_owner);
  v_days smallint[];
  v_last record;
  v_from date;
  v_day date;
  v_plan record;
  v_planned integer;
  v_done integer;
  v_q1_planned integer;
  v_q1_done integer;
  v_approved boolean;
  v_hit boolean;
  v_outcome text;
  v_streak integer := 0;
  v_freezes integer := 2;
  v_toward integer := 0;
  v_target date;
  v_task record;
  v_count integer := 0;
begin
  select s.work_days into v_days from public.owner_settings s where s.id = p_owner;
  v_days := coalesce(v_days, '{1,2,3,4,5}'::smallint[]);

  select d.day, d.streak, d.freezes, d.hits_toward_freeze into v_last
  from public.plan_days d where d.owner_id = p_owner order by d.day desc limit 1;

  if v_last.day is null then
    if not exists (
      select 1 from public.day_plans p
      where p.owner_id = p_owner and p.plan_date = v_today - 1 and p.approved_at is not null
        and cardinality(p.planned_ids) > 0
    ) then
      return 0;
    end if;
    v_from := v_today - 1;
  else
    v_from := greatest(v_last.day + 1, v_today - 60);
    v_streak := v_last.streak;
    v_freezes := v_last.freezes;
    v_toward := v_last.hits_toward_freeze;
  end if;

  v_day := v_from;
  while v_day < v_today loop
    select p.planned_ids, p.q1_ids, p.day_off, p.approved_at into v_plan
    from public.day_plans p where p.owner_id = p_owner and p.plan_date = v_day;
    v_approved := v_plan.approved_at is not null;

    -- Live planned tasks (deleted ones drop out) and those of them done that day.
    select count(*),
           count(*) filter (where (t.completed_at at time zone v_tz)::date = v_day),
           count(*) filter (where t.id = any (coalesce(v_plan.q1_ids, '{}'))),
           count(*) filter (where t.id = any (coalesce(v_plan.q1_ids, '{}'))
                              and (t.completed_at at time zone v_tz)::date = v_day)
      into v_planned, v_done, v_q1_planned, v_q1_done
    from public.tasks t
    where t.owner_id = p_owner and t.deleted_at is null
      and t.id = any (coalesce(v_plan.planned_ids, '{}'));

    v_hit := v_approved and v_q1_done = v_q1_planned and v_done * 100 >= v_planned * 80;
    if coalesce(v_plan.day_off, false) then
      v_outcome := 'off';
    elsif v_hit then
      v_outcome := 'hit';
    elsif not (extract(isodow from v_day)::smallint = any (v_days)) then
      v_outcome := 'rest';
    elsif v_freezes > 0 then
      v_outcome := 'freeze';
      v_freezes := v_freezes - 1;
    else
      v_outcome := 'miss';
    end if;

    if v_outcome = 'hit' then
      v_streak := v_streak + 1;
      v_toward := v_toward + 1;
      if v_toward >= 5 then
        v_toward := 0;
        v_freezes := least(v_freezes + 1, 2);
      end if;
    elsif v_outcome = 'miss' then
      v_streak := 0;
    end if;

    insert into public.plan_days (owner_id, day, outcome, approved, planned, done, q1_planned, q1_done,
                                  streak, freezes, hits_toward_freeze)
    values (p_owner, v_day, v_outcome, v_approved, v_planned, v_done, v_q1_planned, v_q1_done,
            v_streak, v_freezes, v_toward);

    -- Carry: open, undated, unstarted tasks captured that day move to the next work day's start
    -- (a start date the owner cleared is theirs and stays clear).
    v_target := sync.next_work_day(p_owner, greatest(v_day + 1, v_today));
    for v_task in
      select t.id from public.tasks t
      where t.owner_id = p_owner and t.completed_at is null and t.deleted_at is null
        and t.waiting_for is null and t.due_date is null and t.start_date is null
        and coalesce(t.field_source ->> 'start_date', '') <> 'owner'
        and (t.captured_at at time zone v_tz)::date = v_day
      order by t.id
      for update skip locked
    loop
      update public.tasks t set
        start_date = v_target,
        field_edited_at = t.field_edited_at || jsonb_build_object('start_date', to_jsonb(now())),
        field_source = t.field_source || jsonb_build_object('start_date', 'ai')
      where t.id = v_task.id;
      insert into public.ai_changes (owner_id, row_id, field, before, after, model, kind)
      values (p_owner, v_task.id, 'start_date', 'null'::jsonb, to_jsonb(v_target), 'close-day', 'applied');
    end loop;

    v_count := v_count + 1;
    v_day := v_day + 1;
  end loop;
  return v_count;
end;
$$;
