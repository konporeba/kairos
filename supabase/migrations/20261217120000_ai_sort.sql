-- S-04 phase 2: sorting new tasks with AI (edge function `ai-sort`).
--
-- * tasks.ai_sorted_at / ai_sort_started_at / ai_sort_attempts: server-only bookkeeping. A task
--   is sorted once (owner decision: new captures, plus "Sort with AI" on request). A failed run
--   leaves ai_sorted_at empty so the sweep retries it, at most 5 times.
-- * public.claim_ai_sort / public.finish_ai_sort: the function's only way in (service role).
--   A claim reserves tasks for 2 minutes, so the device trigger and the sweep never sort the
--   same task at once.
-- * ai-sort-sweep: pg_cron calls the function every 5 minutes (pg_net), with the URL and the
--   cron secret read from Vault. The function records each sweep in job_runs. If Vault lacks
--   them, the job records a failed run, so a missing setup shows as a warning in the app.

alter table public.tasks
  add column ai_sorted_at timestamptz,
  add column ai_sort_started_at timestamptz,
  add column ai_sort_attempts integer not null default 0 check (ai_sort_attempts >= 0);

comment on column public.tasks.ai_sorted_at is 'When the AI last sorted this task (server only); null = not sorted yet.';
comment on column public.tasks.ai_sort_started_at is 'When a sort run claimed this task (server only); claims expire after 2 minutes.';
comment on column public.tasks.ai_sort_attempts is 'Sort runs that claimed this task (server only); the sweep gives up after 5.';

-- Only new captures are sorted automatically: tasks that exist before this release count as sorted.
update public.tasks set ai_sorted_at = now() where ai_sorted_at is null;

-- The sweep's query: unsorted, live, open tasks, oldest first.
create index tasks_ai_unsorted_idx on public.tasks (owner_id, captured_at)
  where ai_sorted_at is null and deleted_at is null and completed_at is null;

-- Reserves up to p_limit tasks of p_owner for one sort run and returns what the AI needs to
-- see. p_ids null = the sweep (oldest unsorted first); otherwise only those ids. p_force
-- ("Sort with AI") also takes sorted tasks and ignores the attempt limit. Tasks already
-- claimed by a run in the last 2 minutes are skipped.
create function public.claim_ai_sort(p_owner uuid, p_ids uuid[] default null, p_force boolean default false, p_limit integer default 20)
returns setof public.tasks
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
    update public.tasks t set
      ai_sort_started_at = now(),
      ai_sort_attempts = t.ai_sort_attempts + 1
    where t.id in (
      select c.id from public.tasks c
      where c.owner_id = p_owner
        and c.deleted_at is null
        and (p_ids is null or c.id = any (p_ids))
        and (p_force or (c.ai_sorted_at is null and c.completed_at is null and c.ai_sort_attempts < 5))
        and (c.ai_sort_started_at is null or c.ai_sort_started_at < now() - interval '2 minutes')
      order by c.captured_at
      limit greatest(p_limit, 0)
      for update skip locked
    )
    returning t.*;
end;
$$;

-- Ends one task's run: sorted (p_ok) or failed (left for the sweep to retry). Either way the claim is released.
create function public.finish_ai_sort(p_owner uuid, p_task uuid, p_ok boolean)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.tasks t set
    ai_sort_started_at = null,
    ai_sorted_at = case when p_ok then now() else t.ai_sorted_at end
  where t.id = p_task and t.owner_id = p_owner;
$$;

revoke execute on function public.claim_ai_sort(uuid, uuid[], boolean, integer) from public, anon, authenticated;
revoke execute on function public.finish_ai_sort(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.claim_ai_sort(uuid, uuid[], boolean, integer) to service_role;
grant execute on function public.finish_ai_sort(uuid, uuid, boolean) to service_role;

-- --- The sweep ------------------------------------------------------------------------------

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

create schema if not exists jobs;
revoke all on schema jobs from public;

-- Called by pg_cron. Posts to the ai-sort function (which writes job_runs itself). Without the
-- Vault secrets `kairos_ai_sort_url` and `kairos_cron_secret` it records a failed run instead.
create function jobs.ai_sort_sweep()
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
  delete from public.job_runs where job_name = 'ai-sort-sweep' and finished_at < now() - interval '14 days';

  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'kairos_ai_sort_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'kairos_cron_secret';

  if v_url is null or v_secret is null then
    insert into public.job_runs (owner_id, job_name, status, detail, started_at)
    select u.id, 'ai-sort-sweep', 'failed', 'Not set up: Vault secrets kairos_ai_sort_url and kairos_cron_secret are missing', now()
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

revoke execute on function jobs.ai_sort_sweep() from public;

select cron.schedule('ai-sort-sweep', '*/5 * * * *', 'select jobs.ai_sort_sweep()');
