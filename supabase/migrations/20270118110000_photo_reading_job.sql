-- S-14 phase 1: the photo-reading sweep. pg_cron calls the read-photo function every 5 minutes for
-- readings the app didn't finish (app closed, call dropped, captured offline); the function
-- records each sweep in job_runs ('photo-reading'), a heartbeat even with nothing to read.
-- Vault: kairos_read_photo_url (…/functions/v1/read-photo) and kairos_cron_secret. Without them
-- the job records a failed run instead. Not destructive: adds one function and a schedule.

create function jobs.photo_reading_sweep()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
begin
  -- A run every 5 minutes is ~290 rows a day: keep two weeks (the app reads only the latest).
  delete from public.job_runs where job_name = 'photo-reading' and finished_at < now() - interval '14 days';

  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'kairos_read_photo_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'kairos_cron_secret';

  if v_url is null or v_secret is null then
    insert into public.job_runs (owner_id, job_name, status, detail, started_at)
    select u.id, 'photo-reading', 'failed', 'Not set up: Vault secrets kairos_read_photo_url and kairos_cron_secret are missing', now()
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

revoke execute on function jobs.photo_reading_sweep() from public;

select cron.schedule('photo-reading', '*/5 * * * *', 'select jobs.photo_reading_sweep()');
