-- S-10 phase 2: the reminders job. Every minute, in plain SQL, it finds reminder moments that
-- just passed, claims each one once in reminder_sends, and only then calls send-reminders,
-- which delivers them to every device of the owner. So the function runs only when something
-- is due (tens of calls a month, not 43,000).
--
-- Rules:
-- - a moment is claimed if it passed in the last 15 minutes; older ones (missed while the
--   project was paused, or added for a past time) are never pushed, only shown in "Due now";
-- - unique (task_id, fire_at): a moment is claimed once; moving the due date gives new moments;
-- - a claim not finished within 5 minutes is retried, at most 3 attempts, then marked failed;
-- - job_runs: an ok/failed heartbeat every 10 minutes per owner (failed while a reminder
--   failed in the last hour), a failed row at once when set-up is missing; send-reminders adds
--   its own row after each delivery. ~150 rows a day per owner, kept 14 days.
-- Additive: a new table, an index, a function and a cron schedule.

create table public.reminder_sends (
  id bigint generated always as identity primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  task_id uuid not null references public.tasks (id) on delete cascade,
  fire_at timestamptz not null,
  status text not null default 'claimed' check (status in ('claimed', 'sent', 'failed')),
  claimed_at timestamptz not null default now(),
  -- When send-reminders took it; a claim is takeable again only after the job re-claims it.
  taken_at timestamptz,
  finished_at timestamptz,
  attempts integer not null default 1,
  detail text,
  unique (task_id, fire_at)
);
comment on table public.reminder_sends is 'One row per reminder moment the job claimed (S-10): claimed, then sent or failed. Written by the server only.';

create index reminder_sends_open_idx on public.reminder_sends (claimed_at) where status = 'claimed';
create index reminder_sends_owner_idx on public.reminder_sends (owner_id, finished_at desc);

alter table public.reminder_sends enable row level security;

create policy "owner can read own reminder sends" on public.reminder_sends for select to authenticated
  using (owner_id = (select auth.uid()));
-- No insert/update/delete for the app: the job and send-reminders write it.
revoke insert, update, delete on public.reminder_sends from anon, authenticated;

-- The job reads only open, live tasks with reminders near today.
create index tasks_reminders_due_idx on public.tasks (due_date)
  where completed_at is null and deleted_at is null and reminders <> '[]'::jsonb;

-- p_heartbeat: null = every 10th minute (the schedule); tests pass true or false.
-- send-reminders takes the claims it will deliver, atomically, so two overlapping calls never
-- send the same reminder twice. A retry (the job moves claimed_at forward) makes it takeable again.
create function public.take_reminder_claims()
returns table (id bigint, owner_id uuid, task_id uuid, fire_at timestamptz)
language sql
security definer
set search_path = ''
as $$
  update public.reminder_sends s
     set taken_at = now()
   where s.status = 'claimed' and (s.taken_at is null or s.taken_at < s.claimed_at)
  returning s.id, s.owner_id, s.task_id, s.fire_at;
$$;

revoke all on function public.take_reminder_claims() from public, anon, authenticated;
grant execute on function public.take_reminder_claims() to service_role;

create function jobs.reminders_due(p_heartbeat boolean default null)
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
  on conflict (task_id, fire_at) do nothing;
  get diagnostics v_claimed = row_count;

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

select cron.schedule('reminders', '* * * * *', 'select jobs.reminders_due()');
