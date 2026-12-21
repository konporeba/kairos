-- S-22 phase 1: end-of-day wrap-up and the plan streak (FR-030, FR-031).
-- Not destructive: new day_plans columns with defaults, a new server-written table, redefined
-- functions and one new scheduled job.
--
-- * day_plans gains the owner's commitments for the day: planned_ids (every task that had a time
--   slot at any approval that day) and q1_ids (those of them in Q1 then). Both only grow: the
--   server stores the union of what it has and what a device sends, so two devices approving
--   offline converge. day_off marks a day that doesn't count (today or later only). wrapped_at
--   is set once, by "Approve wrap-up"; the same change carries wrap_moves (not stored), the
--   tasks the owner saw listed, which sync.wrap_up moves to the next work day.
-- * Wrap-up moves are the owner's: a dated task gets due date = next work day (time kept) and
--   exactly one new owner postponement; an undated one captured that day gets that start date
--   (not a postponement). They bypass record_owner_postponement, whose "Move to…" rule would
--   otherwise fold a roll-over made that morning into the wrap-up move: skipping the wrap-up
--   gives two postponements there (roll-over this morning, roll-over tonight), so wrapping up
--   must too.
-- * plan_days: one row per closed day — outcome (hit / miss / freeze / rest / off), counts,
--   streak and freezes after it. Written only by jobs.close_days (hourly, after the owner's
--   midnight). A day hits when its plan was approved, every live Q1 task in it is done and at
--   least 80% of its live planned tasks are done (inclusive); done = completed that day in the
--   owner's time zone; deleted tasks drop out. Outcome order: day off → off; hit → hit (rest
--   days too); non-work weekday → rest; else freeze when one is banked, else miss. Streak: hit
--   +1, miss → 0, others keep it. Freezes start at 2, max 2; every 5 hits earn one back.
-- * Closing a day also carries open, undated, unstarted tasks captured that day to the next
--   work day's start date (source ai, logged in ai_changes as model 'close-day', undoable), so
--   a skipped wrap-up leaves tomorrow the same as an approved one.
-- * The roll-over now moves overdue tasks to the next work day (today on a work day): a task
--   left on Friday goes to Monday once, with one postponement of 3 days, not three.

-- --- Day plans: commitments, day off, wrap-up --------------------------------------------------

alter table public.day_plans
  add column planned_ids uuid[] not null default '{}',
  add column q1_ids uuid[] not null default '{}',
  add column day_off boolean not null default false,
  add column wrapped_at timestamptz;

comment on column public.day_plans.planned_ids is 'Every task that had a time slot at any approval of this day (S-22); only grows (union merge).';
comment on column public.day_plans.q1_ids is 'The planned tasks that were urgent and important when approved (S-22); only grows.';
comment on column public.day_plans.day_off is 'The owner marked this day off: it neither breaks nor extends the streak. Set for today or later only.';
comment on column public.day_plans.wrapped_at is 'When the owner approved the end-of-day wrap-up; set once.';

-- The first date on or after p_from whose ISO weekday is one of the owner's work days
-- (Monday–Friday when the owner has no settings row).
create function sync.next_work_day(p_owner uuid, p_from date)
returns date
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_days smallint[];
  v_day date := p_from;
begin
  select s.work_days into v_days from public.owner_settings s where s.id = p_owner;
  v_days := coalesce(v_days, '{1,2,3,4,5}'::smallint[]);
  for i in 0..6 loop
    if extract(isodow from v_day)::smallint = any (v_days) then
      return v_day;
    end if;
    v_day := v_day + 1;
  end loop;
  return p_from; -- unreachable: work_days always holds at least one weekday
end;
$$;

revoke execute on function sync.next_work_day(uuid, date) from public, anon, service_role;

-- The signed-in owner's today (sync.owner_today is not callable by the device role).
create function sync.caller_today()
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select sync.owner_today(auth.uid());
$$;

revoke execute on function sync.caller_today() from public, anon, service_role;
grant execute on function sync.caller_today() to authenticated;

-- Owner moves: unchanged from 20261228120000_waiting_back_to_me.sql, except that moves made by
-- the wrap-up (flag kairos.wrap_up, set by sync.wrap_up) are left to it.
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

-- The wrap-up of one day: moves the listed tasks that are still eligible to the next work day,
-- as the signed-in owner's own edits. Eligible: open, live, not waiting, and either due on or
-- before the day (→ due date, one owner postponement each) or undated, unstarted and captured
-- that day (→ start date). A task the roll-over already moved past the day is skipped, so a
-- wrap-up synced late never counts twice. Returns how many tasks moved.
create function sync.wrap_up(p_plan_date date, p_ids uuid[], p_at timestamptz)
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
        or (t.due_date is null and t.start_date is null and (t.captured_at at time zone v_tz)::date = p_plan_date)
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

-- Day plan changes (from 20261219090000_day_plan.sql) with the S-22 fields:
-- planned_ids / q1_ids merge as unions; day_off follows the later edit but is ignored for a day
-- before the owner's today; wrapped_at is set once, and the change that sets it runs the wrap-up
-- of the tasks in wrap_moves (which is not stored).
create or replace function sync.apply_day_plan_change(change jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid := (change ->> 'row_id')::uuid;
  v_all jsonb := change -> 'fields';
  v_fields jsonb;
  v_at jsonb := to_jsonb((change ->> 'edited_at')::timestamptz);
  v_src jsonb := to_jsonb(coalesce(change ->> 'source', 'owner'));
  v_today date := sync.caller_today();
  v_stamps jsonb;
  v_sources jsonb;
  v_plan_date date;
  v_wrapped timestamptz;
  v_apply jsonb;
  v_sets jsonb;
  v_wrap boolean := false;
begin
  perform sync.check_change(change,
    array['plan_date', 'task_order', 'pins', 'approved_at', 'planned_ids', 'q1_ids', 'day_off', 'wrapped_at', 'wrap_moves'],
    'day plan');
  v_fields := v_all - 'wrap_moves';

  select p.field_edited_at, p.field_source, p.plan_date, p.wrapped_at
    into v_stamps, v_sources, v_plan_date, v_wrapped
  from public.day_plans p where p.id = v_id for update;

  if not found then
    if not (v_fields ? 'plan_date') then
      raise exception 'a new day plan needs plan_date' using errcode = '22023';
    end if;
    v_plan_date := (v_fields ->> 'plan_date')::date;
    if v_plan_date < v_today then
      v_fields := v_fields - 'day_off';
    end if;
    insert into public.day_plans (
      id, owner_id, plan_date, task_order, pins, approved_at,
      planned_ids, q1_ids, day_off, wrapped_at, field_edited_at, field_source
    )
    values (
      v_id, auth.uid(), v_plan_date,
      sync.uuid_set(v_fields -> 'task_order'),
      sync.plan_pins(v_fields -> 'pins'),
      (v_fields ->> 'approved_at')::timestamptz,
      sync.uuid_set(v_fields -> 'planned_ids'),
      sync.uuid_set(v_fields -> 'q1_ids'),
      coalesce((v_fields ->> 'day_off')::boolean, false),
      (v_fields ->> 'wrapped_at')::timestamptz,
      sync.stamp(v_fields, v_at), sync.stamp(v_fields, v_src)
    );
    v_wrap := (v_fields ->> 'wrapped_at') is not null;
  else
    -- Sets always merge (whatever the edit time); the rest follows the later edit.
    v_sets := v_fields - array['task_order', 'pins', 'approved_at', 'day_off', 'wrapped_at', 'plan_date'];
    v_fields := v_fields - array['planned_ids', 'q1_ids'];
    if v_plan_date < v_today then
      v_fields := v_fields - 'day_off';
    end if;
    if v_wrapped is not null or (v_fields ->> 'wrapped_at') is null then
      v_fields := v_fields - 'wrapped_at';
    end if;
    v_apply := sync.winning_fields(jsonb_set(change, '{fields}', v_fields), v_stamps, v_sources);
    -- wrapped_at is set once, whatever the edit time.
    if v_fields ? 'wrapped_at' then
      v_apply := v_apply || jsonb_build_object('wrapped_at', v_fields -> 'wrapped_at');
      v_wrap := true;
    end if;
    if v_apply <> '{}' or v_sets <> '{}' then
      update public.day_plans p set
        -- A plan belongs to its day: plan_date never moves once set.
        task_order  = case when v_apply ? 'task_order' then sync.uuid_set(v_apply -> 'task_order') else p.task_order end,
        pins        = case when v_apply ? 'pins' then sync.plan_pins(v_apply -> 'pins') else p.pins end,
        approved_at = case when v_apply ? 'approved_at' then (v_apply ->> 'approved_at')::timestamptz else p.approved_at end,
        planned_ids = case when v_sets ? 'planned_ids'
                        then sync.uuid_set(to_jsonb(p.planned_ids) || coalesce(v_sets -> 'planned_ids', '[]')) else p.planned_ids end,
        q1_ids      = case when v_sets ? 'q1_ids'
                        then sync.uuid_set(to_jsonb(p.q1_ids) || coalesce(v_sets -> 'q1_ids', '[]')) else p.q1_ids end,
        day_off     = case when v_apply ? 'day_off' then coalesce((v_apply ->> 'day_off')::boolean, false) else p.day_off end,
        wrapped_at  = case when v_apply ? 'wrapped_at' then (v_apply ->> 'wrapped_at')::timestamptz else p.wrapped_at end,
        field_edited_at = p.field_edited_at || sync.stamp((v_apply || v_sets) - 'plan_date', v_at),
        field_source    = p.field_source || sync.stamp((v_apply || v_sets) - 'plan_date', v_src)
      where p.id = v_id;
    end if;
  end if;

  if v_wrap and v_plan_date <= v_today then
    perform sync.wrap_up(v_plan_date, sync.uuid_set(v_all -> 'wrap_moves'), (change ->> 'edited_at')::timestamptz);
  end if;
  return v_id;
end;
$$;

-- --- Closed days ---------------------------------------------------------------------------

create table public.plan_days (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  outcome text not null check (outcome in ('hit', 'miss', 'freeze', 'rest', 'off')),
  approved boolean not null,
  planned integer not null,
  done integer not null,
  q1_planned integer not null,
  q1_done integer not null,
  streak integer not null check (streak >= 0),
  freezes integer not null check (freezes between 0 and 2),
  hits_toward_freeze integer not null check (hits_toward_freeze between 0 and 4),
  closed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, day)
);

comment on table public.plan_days is 'Each closed day''s plan result, streak and freezes after it (S-22). Written by jobs.close_days only.';

create index plan_days_owner_updated_at_idx on public.plan_days (owner_id, updated_at);

create trigger plan_days_set_updated_at before update on public.plan_days
  for each row execute function public.set_updated_at();

alter table public.plan_days enable row level security;

create policy "owner can read own plan days" on public.plan_days for select to authenticated
  using (owner_id = (select auth.uid()));

revoke all on public.plan_days from anon, authenticated;
grant select on public.plan_days to authenticated;

-- Closes one owner's unclosed days before p_today (default: the owner's today), in date order,
-- at most 60 days back. The first run (no closed day yet) closes yesterday only when its plan
-- was approved, so launch never spends a freeze on a day nothing was recorded for. Each closed
-- day also carries its undated tasks to the next work day. Returns how many days it closed.
create function jobs.close_owner_days(p_owner uuid, p_today date default null)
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

revoke execute on function jobs.close_owner_days(uuid, date) from public;

-- Called by pg_cron every hour. One job_runs row per owner: ok with the count, or failed with
-- the error (that owner's closing is rolled back and retried next hour).
create function jobs.close_days()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_started timestamptz;
  v_closed integer;
begin
  if not pg_try_advisory_xact_lock(hashtext('jobs.close_days')) then
    return;
  end if;

  delete from public.job_runs where job_name = 'close-day' and finished_at < now() - interval '14 days';

  for v_owner in select u.id from auth.users u loop
    v_started := clock_timestamp();
    begin
      v_closed := jobs.close_owner_days(v_owner);
      insert into public.job_runs (owner_id, job_name, status, detail, started_at, finished_at)
      values (v_owner, 'close-day', 'ok',
              case when v_closed = 0 then 'Nothing to close'
                   else 'Closed ' || v_closed || ' day' || case when v_closed = 1 then '' else 's' end end,
              v_started, clock_timestamp());
    exception when others then
      insert into public.job_runs (owner_id, job_name, status, detail, started_at, finished_at)
      values (v_owner, 'close-day', 'failed', 'Closing the day failed: ' || sqlerrm, v_started, clock_timestamp());
    end;
  end loop;
end;
$$;

revoke execute on function jobs.close_days() from public;

select cron.schedule('close-day', '10 * * * *', 'select jobs.close_days()');

-- --- Roll-over to the next work day ----------------------------------------------------------

-- From 20261228090000_waiting_for.sql, moving to the next work day (today on a work day) and
-- taking an optional today for tests.
drop function jobs.rollover_owner(uuid);
create function jobs.rollover_owner(p_owner uuid, p_today date default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := coalesce(p_today, sync.owner_today(p_owner));
  v_target date := sync.next_work_day(p_owner, v_today);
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
      due_date = v_target,
      field_edited_at = t.field_edited_at || jsonb_build_object('due_date', to_jsonb(v_now)),
      field_source = t.field_source || jsonb_build_object('due_date', 'ai')
    where t.id = v_task.id;

    insert into public.ai_changes (owner_id, row_id, field, before, after, model, kind)
    values (p_owner, v_task.id, 'due_date', to_jsonb(v_task.due_date), to_jsonb(v_target), 'rollover', 'applied')
    returning id into v_change;

    insert into public.postponements (owner_id, task_id, from_date, to_date, kind, reason, ai_change_id)
    values (p_owner, v_task.id, v_task.due_date, v_target, 'auto',
            'Moved from ' || to_char(v_task.due_date, 'Dy FMDD Mon') || ' — not done', v_change);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

revoke execute on function jobs.rollover_owner(uuid, date) from public;
