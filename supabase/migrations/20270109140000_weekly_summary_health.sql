-- S-27 review fix (F2): the weekly-summary job's hourly run now says when the summary text is
-- stuck. Before, its 'ok' heartbeat replaced the function's failed run within the hour (job
-- health reads the newest run), and a function that crashed or was refused (401) recorded
-- nothing, so a row could stay pending for good. Now the hourly run is 'failed' while this or
-- last week's text is failed, or still pending an hour after the summary was made.
-- The body is 20270109110000_weekly_summary_job.sql's with only the heartbeat insert changed.

create or replace function jobs.weekly_summary_due(p_heartbeat boolean default null)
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
    -- The hourly run is failed while this or last week's summary text is failed, or still
    -- pending an hour after the summary was made (the function crashed or was refused), so the
    -- warning stays until a Retry or a later sweep writes it.
    insert into public.job_runs (owner_id, job_name, status, detail, started_at, finished_at)
    select u.id, 'weekly-summary',
           case when s.week_start is null then 'ok' else 'failed' end,
           case when s.week_start is null then 'Checking for the weekly summary every 5 minutes'
                else 'Summary text not written for week of ' || to_char(s.week_start, 'FMDD Mon')
                     || case when s.summary_status = 'failed' then ' (Retry on the weekly review)'
                             else ' (still waiting an hour after the summary)' end
           end,
           v_started, clock_timestamp()
    from auth.users u
    left join lateral (
      select w.week_start, w.summary_status
      from public.weekly_reviews w
      where w.owner_id = u.id
        and w.week_start >= date_trunc('week', sync.owner_today(u.id)::timestamp)::date - 7
        and (w.summary_status = 'failed'
             or (w.summary_status = 'pending' and w.summarised_at < v_now - interval '1 hour'))
      order by w.week_start desc
      limit 1
    ) s on true;
  end if;
end;
$$;
