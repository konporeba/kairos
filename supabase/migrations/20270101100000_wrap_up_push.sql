-- S-22 phase 4: the wrap-up push. A third kind of moment in the reminders job: 'wrap_up', one
-- per owner and work day at the owner's work-day end (owner_settings.work_end, their time zone),
-- not claimed when that day's plan is already wrapped up or marked off. It belongs to the owner,
-- not to a task, so task_id is null for it (and only for it). send-reminders re-checks the day
-- before sending and opens Today with the wrap-up (?wrapup=1).
-- Changes: reminder_sends.task_id nullable, kind check, a per-owner unique moment;
-- jobs.reminders_due redefined from 20261228130000_follow_up_once_a_day.sql with the wrap-up claim.

alter table public.reminder_sends alter column task_id drop not null;
alter table public.reminder_sends drop constraint reminder_sends_kind_check;
alter table public.reminder_sends
  add constraint reminder_sends_kind_check check (kind in ('reminder', 'follow_up', 'wrap_up')),
  add constraint reminder_sends_task_for_kind check ((kind = 'wrap_up') = (task_id is null));
create unique index reminder_sends_wrap_up_key on public.reminder_sends (owner_id, fire_at) where kind = 'wrap_up';
comment on column public.reminder_sends.kind is 'reminder (S-10), follow_up (S-11, a waiting task''s follow-up day) or wrap_up (S-22, the end-of-day wrap-up; no task).';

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
