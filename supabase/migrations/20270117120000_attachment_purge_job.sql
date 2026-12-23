-- S-15 phase 5: the nightly attachment clean-up. Removed attachments (and those of deleted tasks)
-- stay restorable for 30 days; after that the attachments-purge function deletes the file and marks
-- its rows purged_at, which drops them from every device. A file no row points to (an upload whose
-- row never arrived) is deleted after 1 day. A file shared with a live repeat copy is kept.
-- The job only calls the function; the function writes the job_runs row (ok or failed, with counts).
-- Vault: kairos_attachments_purge_url (…/functions/v1/attachments-purge) and kairos_cron_secret.

-- What the purge decides from: every owner, each unpurged row's file and when it went away (null
-- while live), and every file in the bucket with its age. The decision is in attachments-purge.
create function public.attachment_purge_facts()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'owners', coalesce((select jsonb_agg(u.id) from auth.users u), '[]'::jsonb),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object('file_path', a.file_path, 'gone_at', least(a.removed_at, t.deleted_at)))
      from public.task_attachments a
      join public.tasks t on t.id = a.task_id
      where a.purged_at is null
    ), '[]'::jsonb),
    'objects', coalesce((
      select jsonb_agg(jsonb_build_object('name', o.name, 'created_at', o.created_at))
      from storage.objects o
      where o.bucket_id = 'attachments'
    ), '[]'::jsonb)
  )
$$;

revoke execute on function public.attachment_purge_facts() from public, anon, authenticated;
grant execute on function public.attachment_purge_facts() to service_role;

-- Marks the rows of deleted files purged (only called after the files were deleted). Returns the
-- number of rows marked.
create function public.attachment_mark_purged(p_paths text[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  update public.task_attachments
     set purged_at = now()
   where file_path = any (p_paths)
     and purged_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke execute on function public.attachment_mark_purged(text[]) from public, anon, authenticated;
grant execute on function public.attachment_mark_purged(text[]) to service_role;

create function jobs.attachments_purge()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_started timestamptz := clock_timestamp();
  v_url text;
  v_secret text;
begin
  if not pg_try_advisory_xact_lock(hashtext('jobs.attachments_purge')) then
    return;
  end if;

  delete from public.job_runs where job_name = 'attachments-purge' and finished_at < now() - interval '30 days';

  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'kairos_attachments_purge_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'kairos_cron_secret';

  if v_url is null or v_secret is null then
    insert into public.job_runs (owner_id, job_name, status, detail, started_at, finished_at)
    select u.id, 'attachments-purge', 'failed',
           'Not set up: Vault secrets kairos_attachments_purge_url and kairos_cron_secret are missing',
           v_started, clock_timestamp()
    from auth.users u;
    return;
  end if;

  perform net.http_post(
    url := v_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-kairos-cron', v_secret),
    body := jsonb_build_object('purge', true),
    timeout_milliseconds := 150000
  );
end;
$$;

revoke execute on function jobs.attachments_purge() from public;

select cron.schedule('attachments-purge', '30 3 * * *', 'select jobs.attachments_purge()');
