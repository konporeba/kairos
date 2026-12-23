-- S-24 phase 4: habit reminders. A fifth kind of moment in the reminders job: 'habit', one per
-- habit and day at the habit's reminder time (owner's time zone), claimed only while the habit is
-- due and not done that day (sync.habit_standing mirrors todayHabit in src/lib/habits.ts):
--   - not deleted, and the schedule in force that day is not paused;
--   - not a day off (day_plans.day_off, or a closed plan_days 'off');
--   - daily: count < target; weekdays: scheduled that weekday and count < target;
--   - weekly (Mon–Sun): days done this week < quota (per_week less the week's days off) and
--     today's count < target.
-- send-reminders re-checks through public.habit_reminder_state before sending (a check-in made
-- meanwhile skips it) and opens the Habits screen.
-- Changes: reminder_sends.habit_id, kind and task/habit checks, a per-habit unique moment;
-- take_reminder_claims returns habit_id; jobs.reminders_due redefined from
-- 20270101100000_wrap_up_push.sql with the habit claim (everything else unchanged).

alter table public.reminder_sends add column habit_id uuid references public.habits (id) on delete cascade;
alter table public.reminder_sends drop constraint reminder_sends_kind_check;
alter table public.reminder_sends drop constraint reminder_sends_task_for_kind;
alter table public.reminder_sends
  add constraint reminder_sends_kind_check check (kind in ('reminder', 'follow_up', 'wrap_up', 'weekly_summary', 'habit')),
  add constraint reminder_sends_task_for_kind check ((kind in ('wrap_up', 'weekly_summary', 'habit')) = (task_id is null)),
  add constraint reminder_sends_habit_for_kind check ((kind = 'habit') = (habit_id is not null));
create unique index reminder_sends_habit_key on public.reminder_sends (habit_id, fire_at) where kind = 'habit';
comment on column public.reminder_sends.kind is 'reminder (S-10), follow_up (S-11, a waiting task''s follow-up day), wrap_up (S-22, the end-of-day wrap-up; no task), weekly_summary (S-27, the weekly review; no task) or habit (S-24, a habit not yet done; habit_id, no task).';
comment on column public.reminder_sends.habit_id is 'The habit a habit reminder is for (S-24); null for every other kind.';

-- --- Where a habit stands on a day ------------------------------------------------------------

-- {name, due, weekly, count, target, week_done, quota} for a habit on a day, or null when the
-- habit does not exist. `due`: the reminder should go (see the header).
create function sync.habit_standing(p_habit uuid, p_day date)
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

  select coalesce(c.count, 0) into v_count
  from (select 1) one
  left join public.habit_checkins c on c.habit_id = p_habit and c.day = p_day;

  v_off := exists (select 1 from public.day_plans p where p.owner_id = v_habit.owner_id and p.plan_date = p_day and p.day_off)
        or exists (select 1 from public.plan_days d where d.owner_id = v_habit.owner_id and d.day = p_day and d.outcome = 'off');

  if v_entry ->> 'kind' = 'weekly' then
    select count(*) into v_week_done
    from public.habit_checkins c
    where c.habit_id = p_habit and c.day between v_monday and p_day and c.count >= v_habit.target;
    select count(*) into v_off_days
    from generate_series(v_monday, v_monday + 6, interval '1 day') g(d)
    where exists (select 1 from public.day_plans p where p.owner_id = v_habit.owner_id and p.plan_date = g.d::date and p.day_off)
       or exists (select 1 from public.plan_days x where x.owner_id = v_habit.owner_id and x.day = g.d::date and x.outcome = 'off');
    v_quota := greatest(0, (v_entry ->> 'per_week')::integer - v_off_days);
  end if;

  if v_habit.deleted_at is null and v_entry is not null and not v_off and v_count < v_habit.target then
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
    'target', v_habit.target,
    'week_done', v_week_done,
    'quota', v_quota
  );
end;
$$;

revoke execute on function sync.habit_standing(uuid, date) from public, anon, authenticated, service_role;

-- For send-reminders (service role): a habit's standing on a day, to re-check a claim.
create function public.habit_reminder_state(p_habit uuid, p_day date)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select sync.habit_standing(p_habit, p_day);
$$;

revoke all on function public.habit_reminder_state(uuid, date) from public, anon, authenticated;
grant execute on function public.habit_reminder_state(uuid, date) to service_role;

-- --- Claims carry the habit ---------------------------------------------------------------------

drop function public.take_reminder_claims();
create function public.take_reminder_claims()
returns table (id bigint, owner_id uuid, task_id uuid, habit_id uuid, kind text, fire_at timestamptz)
language sql
security definer
set search_path = ''
as $$
  update public.reminder_sends s
     set taken_at = now()
   where s.status = 'claimed' and (s.taken_at is null or s.taken_at < s.claimed_at)
  returning s.id, s.owner_id, s.task_id, s.habit_id, s.kind, s.fire_at;
$$;
revoke all on function public.take_reminder_claims() from public, anon, authenticated;
grant execute on function public.take_reminder_claims() to service_role;

-- --- The reminders job, with habits -------------------------------------------------------------

create or replace function jobs.reminders_due(p_heartbeat boolean default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_started timestamptz := clock_timestamp();
  v_heartbeat boolean := coalesce(p_heartbeat, extract(minute from now())::int % 10 = 0);
  v_claimed integer;
  v_retried integer;
  v_follow integer;
  v_url text;
  v_secret text;
begin
  -- Overlapping runs: the second one does nothing.
  if not pg_try_advisory_xact_lock(hashtext('jobs.reminders_due')) then
    return;
  end if;

  if v_heartbeat then
    delete from public.job_runs where job_name = 'reminders' and finished_at < v_now - interval '14 days';
    delete from public.reminder_sends where status <> 'claimed' and claimed_at < v_now - interval '30 days';
    -- pg_cron keeps every run's details and never purges them; a per-minute job adds ~1,440
    -- rows a day (review F2). Keep a week, for every job. Never fail the job over it.
    begin
      delete from cron.job_run_details where end_time < v_now - interval '7 days';
    exception when others then
      null;
    end;
  end if;

  -- Claim the moments that just passed (each once).
  insert into public.reminder_sends (owner_id, task_id, fire_at, claimed_at)
  select t.owner_id, t.id, m.fire_at, v_now
  from public.tasks t
  cross join lateral sync.reminder_moments(t.due_date, t.due_time, t.reminders, sync.owner_time_zone(t.owner_id)) as m(fire_at)
  where t.completed_at is null
    and t.deleted_at is null
    and t.reminders <> '[]'::jsonb
    and t.due_date between (v_now at time zone 'UTC')::date - 8 and (v_now at time zone 'UTC')::date + 8
    and m.fire_at <= v_now
    and m.fire_at > v_now - interval '15 minutes'
  on conflict (task_id, kind, fire_at) do nothing;
  get diagnostics v_claimed = row_count;

  -- S-11: follow-ups due, on their day at the owner's follow-up time (each once).
  insert into public.reminder_sends (owner_id, task_id, kind, fire_at, claimed_at)
  select t.owner_id, t.id, 'follow_up', m.fire_at, v_now
  from public.tasks t
  cross join lateral (
    select (t.follow_up_on + sync.owner_follow_up_time(t.owner_id)) at time zone sync.owner_time_zone(t.owner_id) as fire_at
  ) m
  where t.waiting_for is not null
    and t.completed_at is null
    and t.deleted_at is null
    and t.follow_up_on between (v_now at time zone 'UTC')::date - 1 and (v_now at time zone 'UTC')::date + 1
    and m.fire_at <= v_now
    and m.fire_at > v_now - interval '15 minutes'
    -- One nudge a follow-up day: a follow-up time moved later after the nudge adds no second.
    and not exists (
      select 1 from public.reminder_sends s
      where s.task_id = t.id and s.kind = 'follow_up'
        and (s.fire_at at time zone sync.owner_time_zone(t.owner_id))::date = t.follow_up_on
    )
  on conflict (task_id, kind, fire_at) do nothing;
  get diagnostics v_follow = row_count;
  v_claimed := v_claimed + v_follow;

  -- S-22: the wrap-up nudge, once a work day at the owner's work-day end, unless the day is
  -- already wrapped up or off.
  insert into public.reminder_sends (owner_id, task_id, kind, fire_at, claimed_at)
  select u.id, null, 'wrap_up', m.fire_at, v_now
  from auth.users u
  left join public.owner_settings s on s.id = u.id
  cross join lateral (select sync.owner_today(u.id) as day, sync.owner_time_zone(u.id) as tz) o
  cross join lateral (select (o.day + coalesce(s.work_end, time '17:00')) at time zone o.tz as fire_at) m
  where extract(isodow from o.day)::smallint = any (coalesce(s.work_days, '{1,2,3,4,5}'::smallint[]))
    and m.fire_at <= v_now
    and m.fire_at > v_now - interval '15 minutes'
    and not exists (
      select 1 from public.day_plans p
      where p.owner_id = u.id and p.plan_date = o.day and (p.wrapped_at is not null or p.day_off)
    )
    -- One nudge a day: a work end moved later after the nudge adds no second.
    and not exists (
      select 1 from public.reminder_sends r
      where r.owner_id = u.id and r.kind = 'wrap_up' and (r.fire_at at time zone o.tz)::date = o.day
    )
  on conflict do nothing;
  get diagnostics v_follow = row_count;
  v_claimed := v_claimed + v_follow;

  -- S-24: a habit not yet done, once a day at its reminder time, on days it is due.
  insert into public.reminder_sends (owner_id, task_id, habit_id, kind, fire_at, claimed_at)
  select h.owner_id, null, h.id, 'habit', m.fire_at, v_now
  from public.habits h
  cross join lateral (select sync.owner_today(h.owner_id) as day, sync.owner_time_zone(h.owner_id) as tz) o
  cross join lateral (select (o.day + h.reminder_time) at time zone o.tz as fire_at) m
  where h.reminder_time is not null
    and h.deleted_at is null
    and m.fire_at <= v_now
    and m.fire_at > v_now - interval '15 minutes'
    and (sync.habit_standing(h.id, o.day) ->> 'due')::boolean
    -- One nudge a day: a reminder time moved later after the nudge adds no second.
    and not exists (
      select 1 from public.reminder_sends r
      where r.habit_id = h.id and r.kind = 'habit' and (r.fire_at at time zone o.tz)::date = o.day
    )
  on conflict do nothing;
  get diagnostics v_follow = row_count;
  v_claimed := v_claimed + v_follow;

  -- Retry claims the sender did not finish; give up after 3 attempts.
  update public.reminder_sends s
     set status = 'failed', finished_at = v_now, detail = coalesce(s.detail, 'Not delivered after 3 attempts')
   where s.status = 'claimed' and s.claimed_at < v_now - interval '5 minutes' and s.attempts >= 3;
  update public.reminder_sends s
     set claimed_at = v_now, attempts = s.attempts + 1
   where s.status = 'claimed' and s.claimed_at < v_now - interval '5 minutes';
  get diagnostics v_retried = row_count;

  if v_claimed + v_retried > 0 then
    select decrypted_secret into v_url from vault.decrypted_secrets where name = 'kairos_send_reminders_url';
    select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'kairos_cron_secret';
    if v_url is null or v_secret is null then
      insert into public.job_runs (owner_id, job_name, status, detail, started_at, finished_at)
      select o.owner_id, 'reminders', 'failed',
             'Not set up: Vault secrets kairos_send_reminders_url and kairos_cron_secret are missing', v_started, clock_timestamp()
      from (select distinct s.owner_id from public.reminder_sends s where s.status = 'claimed') o;
    else
      perform net.http_post(
        url := v_url,
        headers := jsonb_build_object('Content-Type', 'application/json', 'x-kairos-cron', v_secret),
        body := jsonb_build_object('sweep', true),
        timeout_milliseconds := 60000
      );
    end if;
  end if;

  if v_heartbeat then
    insert into public.job_runs (owner_id, job_name, status, detail, started_at, finished_at)
    select u.id, 'reminders',
           case when f.failed > 0 then 'failed' else 'ok' end,
           case when f.failed > 0
                then f.failed || ' reminder' || case when f.failed = 1 then '' else 's' end || ' not delivered in the last hour'
                else 'Checking reminders every minute' end,
           v_started, clock_timestamp()
    from auth.users u
    cross join lateral (
      select count(*) as failed from public.reminder_sends s
      where s.owner_id = u.id and s.status = 'failed' and s.finished_at > v_now - interval '1 hour'
    ) f;
  end if;
end;
$$;

revoke execute on function jobs.reminders_due(boolean) from public;
