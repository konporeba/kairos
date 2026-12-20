-- S-12 phase 2: the meeting-notes sweep, every 10 minutes. Like ai-sort-sweep: pg_cron posts
-- to the meeting-notes function (which writes job_runs itself) with the URL and the cron secret
-- read from Vault. Without them it records a failed run, so a missing setup shows in the app.

create function jobs.meeting_notes_sweep()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
begin
  -- 144 runs a day: keep two weeks (the app reads only the latest).
  delete from public.job_runs where job_name = 'meeting-notes' and finished_at < now() - interval '14 days';

  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'kairos_meeting_notes_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'kairos_cron_secret';

  if v_url is null or v_secret is null then
    insert into public.job_runs (owner_id, job_name, status, detail, started_at)
    select u.id, 'meeting-notes', 'failed', 'Not set up: Vault secrets kairos_meeting_notes_url and kairos_cron_secret are missing', now()
    from auth.users u;
    return;
  end if;

  perform net.http_post(
    url := v_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-kairos-cron', v_secret),
    body := jsonb_build_object('sweep', true),
    timeout_milliseconds := 150000
  );
end;
$$;

revoke execute on function jobs.meeting_notes_sweep() from public;

select cron.schedule('meeting-notes', '*/10 * * * *', 'select jobs.meeting_notes_sweep()');
