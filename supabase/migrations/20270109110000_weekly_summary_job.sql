-- S-27 phase 1: the weekly-summary job, every 5 minutes. At each owner's summary moment (their
-- review day and time, in their time zone) it stores the figures of the Mon–Sun week holding that
-- moment on the week's weekly_reviews row and claims one 'weekly_summary' push (no task), which
-- send-reminders words from the figures. Then it hands rows waiting for their AI text to the
-- weekly-summary function. A missed run catches up later in the same week, but pushes only while
-- the moment is under 2 hours old (no stale push at night after an outage).
-- Changes: reminder_sends kind check and task check widened, a per-owner unique moment for the new
-- kind; a new job function and schedule.

alter table public.reminder_sends drop constraint reminder_sends_kind_check;
alter table public.reminder_sends drop constraint reminder_sends_task_for_kind;
alter table public.reminder_sends
  add constraint reminder_sends_kind_check check (kind in ('reminder', 'follow_up', 'wrap_up', 'weekly_summary')),
  add constraint reminder_sends_task_for_kind check ((kind in ('wrap_up', 'weekly_summary')) = (task_id is null));
create unique index reminder_sends_weekly_summary_key on public.reminder_sends (owner_id, fire_at) where kind = 'weekly_summary';
comment on column public.reminder_sends.kind is 'reminder (S-10), follow_up (S-11, a waiting task''s follow-up day), wrap_up (S-22, the end-of-day wrap-up; no task) or weekly_summary (S-27, the weekly review; no task).';

-- The moment an owner's summary for a week is made: its review day at the review time, in the
-- owner's time zone (Sunday 18:00 without settings).
create function sync.review_moment(p_owner uuid, p_week_start date)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select ((p_week_start + (coalesce(s.review_day, 7) - 1)) + coalesce(s.review_time, time '18:00'))
         at time zone sync.owner_time_zone(p_owner)
  from (select 1) one
  left join public.owner_settings s on s.id = p_owner
$$;

revoke execute on function sync.review_moment(uuid, date) from public, anon, authenticated, service_role;

create function jobs.weekly_summary_due(p_heartbeat boolean default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_started timestamptz := clock_timestamp();
  v_heartbeat boolean := coalesce(p_heartbeat, extract(minute from now())::int < 5);
  v_owner uuid;
  v_week date;
  v_moment timestamptz;
  v_finished timestamptz;
  v_claimed integer := 0;
  v_new integer;
  v_pending boolean;
  v_url text;
  v_secret text;
  v_failed text;
begin
  -- Overlapping runs: the second one does nothing.
  if not pg_try_advisory_xact_lock(hashtext('jobs.weekly_summary_due')) then
    return;
  end if;

  if v_heartbeat then
    delete from public.job_runs where job_name = 'weekly-summary' and finished_at < v_now - interval '14 days';
  end if;

  for v_owner in select u.id from auth.users u loop
    -- The most recent moment that has passed: this week's, else last week's.
    v_week := date_trunc('week', sync.owner_today(v_owner)::timestamp)::date;
    v_moment := sync.review_moment(v_owner, v_week);
    if v_moment > v_now then
      v_week := v_week - 7;
      v_moment := sync.review_moment(v_owner, v_week);
    end if;

    if exists (select 1 from public.weekly_reviews w where w.owner_id = v_owner and w.week_start = v_week and w.summarised_at is not null) then
      continue;
    end if;

    insert into public.weekly_reviews (id, owner_id, week_start, summarised_at, figures, summary_status, summary_attempts)
    values (sync.weekly_review_id(v_owner, v_week), v_owner, v_week, v_now, sync.week_review_figures(v_owner, v_week), 'pending', 0)
    on conflict (owner_id, week_start) do update
      set summarised_at = excluded.summarised_at,
          figures = excluded.figures,
          summary_status = 'pending',
          summary_attempts = 0
    returning finished_at into v_finished;

    -- One push a week, while the moment is recent, unless the review is already finished.
    if v_finished is null and v_moment > v_now - interval '2 hours' then
      insert into public.reminder_sends (owner_id, task_id, kind, fire_at, claimed_at)
      values (v_owner, null, 'weekly_summary', v_moment, v_now)
      on conflict do nothing;
      get diagnostics v_new = row_count;
      v_claimed := v_claimed + v_new;
    end if;
  end loop;

  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'kairos_cron_secret';

  if v_claimed > 0 then
    select decrypted_secret into v_url from vault.decrypted_secrets where name = 'kairos_send_reminders_url';
    if v_url is null or v_secret is null then
      v_failed := 'Not set up: Vault secrets kairos_send_reminders_url and kairos_cron_secret are missing';
    else
      perform net.http_post(
        url := v_url,
        headers := jsonb_build_object('Content-Type', 'application/json', 'x-kairos-cron', v_secret),
        body := jsonb_build_object('sweep', true),
        timeout_milliseconds := 60000
      );
    end if;
  end if;

  select exists (
    select 1 from public.weekly_reviews w where w.summary_status = 'pending' and w.summary_attempts < 3
  ) into v_pending;
  if v_pending then
    select decrypted_secret into v_url from vault.decrypted_secrets where name = 'kairos_weekly_summary_url';
    if v_url is null or v_secret is null then
      v_failed := coalesce(v_failed || '; ', '') || 'Not set up: Vault secrets kairos_weekly_summary_url and kairos_cron_secret are missing';
    else
      perform net.http_post(
        url := v_url,
        headers := jsonb_build_object('Content-Type', 'application/json', 'x-kairos-cron', v_secret),
        body := jsonb_build_object('sweep', true),
        timeout_milliseconds := 150000
      );
    end if;
  end if;

  if v_failed is not null then
    insert into public.job_runs (owner_id, job_name, status, detail, started_at, finished_at)
    select u.id, 'weekly-summary', 'failed', v_failed, v_started, clock_timestamp() from auth.users u;
  elsif v_heartbeat then
    insert into public.job_runs (owner_id, job_name, status, detail, started_at, finished_at)
    select u.id, 'weekly-summary', 'ok', 'Checking for the weekly summary every 5 minutes', v_started, clock_timestamp()
    from auth.users u;
  end if;
end;
$$;

revoke execute on function jobs.weekly_summary_due(boolean) from public;

select cron.schedule('weekly-summary', '*/5 * * * *', 'select jobs.weekly_summary_due()');
