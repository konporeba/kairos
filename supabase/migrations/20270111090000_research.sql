-- S-28 + S-29 phase 1: the research agent's data (FR-036, FR-037). Where research may look, how
-- runs and their results are stored, and the calls that start, claim and pick.
--
-- * owner_settings.home_area / research_radius_km: the owner's home area as free text ("Kraków,
--   Podgórze") and how far nearby research may look. Synced as settings, the owner's only: the
--   AI never sets them. The device's location is never read (PRD NFR).
-- * public.research_runs: one row per research run, queued → running → done | failed, holding
--   the structured result. The owner reads them (per task, not synced); every write goes through
--   the functions below or the task-research function (service role).
--   Result shape, mirrored by ResearchResult in src/lib/ai-api.ts:
--     nearby / products: { summary, shortfall?, options: [...] }
--     topic:             { summary, shortfall?, writeUp, sources: [{ title, url }] }
-- * Retention: when a run finishes, a task keeps its newest finished run, the newest done run
--   before it (the "earlier results") and the run holding the owner's pick; older runs are
--   deleted. A failure is kept only while it is the newest run, so a failed re-run never pushes
--   out good results.
-- * public.research_usage: runs started per owner and local day, for the cap of 20 a day. A
--   counter rather than a count of runs, because retention deletes runs.
-- * public.start_research / public.choose_research_option: the owner's calls.
-- * public.claim_research: the task-research function's claim (service role only; in public
--   like claim_ai_sort, the only schema the API serves). A run stuck in 'running' for 3 minutes
--   is retried once, then failed.
-- * research-sweep: pg_cron calls the function every 5 minutes for runs the app didn't finish;
--   the function records each sweep in job_runs.
-- Not destructive: adds columns with defaults, two tables and functions; redefines
-- sync.apply_setting_change from 20270109090000_weekly_review.sql (every existing field kept).

-- --- Settings ----------------------------------------------------------------------------------

alter table public.owner_settings
  add column home_area text check (home_area is null or char_length(home_area) between 1 and 120),
  add column research_radius_km smallint not null default 25 check (research_radius_km in (10, 25, 50));
comment on column public.owner_settings.home_area is 'Where nearby research looks, as the owner typed it (S-28); null = not set. The only location research uses.';
comment on column public.owner_settings.research_radius_km is 'How far nearby research looks from the home area, in km: 10, 25 or 50 (S-28).';

create or replace function sync.apply_setting_change(change jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid := (change ->> 'row_id')::uuid;
  v_fields jsonb := change -> 'fields';
  v_at jsonb := to_jsonb((change ->> 'edited_at')::timestamptz);
  v_src jsonb := to_jsonb(coalesce(change ->> 'source', 'owner'));
  v_stamps jsonb;
  v_sources jsonb;
  v_apply jsonb;
begin
  perform sync.check_change(change, array['work_start', 'work_end', 'best_start', 'best_end', 'work_days', 'time_zone', 'follow_up_time', 'review_day', 'review_time', 'home_area', 'research_radius_km'], 'setting');
  if v_id is distinct from auth.uid() then
    raise exception 'a setting change must name the signed-in owner' using errcode = '42501';
  end if;
  -- Refuse a bad set before anything is written, whether or not it would win.
  if v_fields ? 'work_days' then
    perform sync.work_days(v_fields -> 'work_days');
  end if;
  -- S-10: a time zone Postgres knows (reminders, the roll-over and "today" use it).
  if v_fields ? 'time_zone' and not exists (select 1 from pg_catalog.pg_timezone_names where name = v_fields ->> 'time_zone') then
    raise exception 'unknown time zone: %', v_fields ->> 'time_zone' using errcode = '22023';
  end if;
  -- S-11: HH:MM.
  if v_fields ? 'follow_up_time' and coalesce(v_fields ->> 'follow_up_time', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
    raise exception 'follow_up_time must be HH:MM' using errcode = '22023';
  end if;
  -- S-27: the review day and time are the owner's; the AI never sets them.
  if (v_fields ? 'review_day' or v_fields ? 'review_time') and coalesce(change ->> 'source', 'owner') = 'ai' then
    raise exception 'the AI may not change the weekly review time' using errcode = '22023';
  end if;
  if v_fields ? 'review_day' and coalesce(v_fields ->> 'review_day', '') !~ '^[1-7]$' then
    raise exception 'review_day must be 1 to 7' using errcode = '22023';
  end if;
  if v_fields ? 'review_time' and coalesce(v_fields ->> 'review_time', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
    raise exception 'review_time must be HH:MM' using errcode = '22023';
  end if;
  -- S-28: the home area and radius are the owner's; the AI never sets them. A blank area clears it.
  if (v_fields ? 'home_area' or v_fields ? 'research_radius_km') and coalesce(change ->> 'source', 'owner') = 'ai' then
    raise exception 'the AI may not change the home area' using errcode = '22023';
  end if;
  if v_fields ? 'home_area' then
    if jsonb_typeof(v_fields -> 'home_area') not in ('string', 'null') then
      raise exception 'home_area must be text or null' using errcode = '22023';
    end if;
    if char_length(btrim(coalesce(v_fields ->> 'home_area', ''))) > 120 then
      raise exception 'home_area must be at most 120 characters' using errcode = '22023';
    end if;
  end if;
  if v_fields ? 'research_radius_km' and coalesce(v_fields ->> 'research_radius_km', '') not in ('10', '25', '50') then
    raise exception 'research_radius_km must be 10, 25 or 50' using errcode = '22023';
  end if;

  select s.field_edited_at, s.field_source into v_stamps, v_sources
  from public.owner_settings s where s.owner_id = v_id for update;

  if not found then
    insert into public.owner_settings (owner_id, field_edited_at, field_source) values (v_id, '{}', '{}');
    v_stamps := '{}';
    v_sources := '{}';
  end if;

  v_apply := sync.winning_fields(change, v_stamps, v_sources);
  if v_apply <> '{}' then
    update public.owner_settings s set
      work_start = case when v_apply ? 'work_start' then (v_apply ->> 'work_start')::time else s.work_start end,
      work_end   = case when v_apply ? 'work_end' then (v_apply ->> 'work_end')::time else s.work_end end,
      best_start = case when v_apply ? 'best_start' then (v_apply ->> 'best_start')::time else s.best_start end,
      best_end   = case when v_apply ? 'best_end' then (v_apply ->> 'best_end')::time else s.best_end end,
      work_days  = case when v_apply ? 'work_days' then sync.work_days(v_apply -> 'work_days') else s.work_days end,
      time_zone  = case when v_apply ? 'time_zone' then v_apply ->> 'time_zone' else s.time_zone end,
      follow_up_time = case when v_apply ? 'follow_up_time' then (v_apply ->> 'follow_up_time')::time else s.follow_up_time end,
      review_day  = case when v_apply ? 'review_day' then (v_apply ->> 'review_day')::smallint else s.review_day end,
      review_time = case when v_apply ? 'review_time' then (v_apply ->> 'review_time')::time else s.review_time end,
      home_area   = case when v_apply ? 'home_area' then nullif(btrim(regexp_replace(coalesce(v_apply ->> 'home_area', ''), '\s+', ' ', 'g')), '') else s.home_area end,
      research_radius_km = case when v_apply ? 'research_radius_km' then (v_apply ->> 'research_radius_km')::smallint else s.research_radius_km end,
      field_edited_at = s.field_edited_at || sync.stamp(v_apply, v_at),
      field_source    = s.field_source || sync.stamp(v_apply, v_src)
    where s.owner_id = v_id;
  end if;
  return v_id;
end;
$$;

-- --- Research runs -----------------------------------------------------------------------------

create table public.research_runs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  task_id uuid not null references public.tasks (id) on delete cascade,
  kind text not null check (kind in ('nearby', 'products', 'topic')),
  query text check (query is null or char_length(query) between 1 and 300),
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  attempt smallint not null default 0 check (attempt >= 0),
  claimed_at timestamptz,
  error text,
  result jsonb,
  model text,
  -- clock_timestamp(): runs started in one transaction still order (retention keeps the newest).
  created_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz,
  chosen_index smallint check (chosen_index is null or chosen_index >= 0),
  constraint research_runs_result_when_done check ((status = 'done') = (result is not null)),
  constraint research_runs_choice_when_done check (chosen_index is null or status = 'done')
);
comment on table public.research_runs is 'S-28: research runs on a task and their results; written only by start_research, choose_research_option and the task-research function.';
comment on column public.research_runs.query is 'The owner''s optional "what to look for" hint.';
comment on column public.research_runs.attempt is 'Claims so far: a run stuck running is retried once (attempt 2), then failed.';
comment on column public.research_runs.result is 'The structured result once done (see the migration header for its shape).';
comment on column public.research_runs.chosen_index is 'The option the owner picked (0-based) on a nearby or products run; at most one run per task has one.';

-- One run at a time per task.
create unique index research_runs_one_active_idx on public.research_runs (task_id) where status in ('queued', 'running');
create index research_runs_task_idx on public.research_runs (task_id, created_at desc);
-- The sweep's query.
create index research_runs_pending_idx on public.research_runs (created_at) where status in ('queued', 'running');

alter table public.research_runs enable row level security;

create policy "owner can read own research runs"
  on public.research_runs for select
  to authenticated
  using (owner_id = (select auth.uid()));

-- No insert/update/delete policies, and no write grants either: runs change only through the
-- functions below (security definer) or the service role.
revoke insert, update, delete, truncate on public.research_runs from anon, authenticated;
revoke all on public.research_runs from anon;

-- A finished run gets its finish time, and the task's older runs go (see Retention above).
create function public.research_runs_finished()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.status in ('done', 'failed') and old.status not in ('done', 'failed') then
    new.finished_at := coalesce(new.finished_at, now());
  end if;
  return new;
end;
$$;

create function public.research_runs_prune()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_newest uuid;
  v_earlier uuid;
begin
  select r.id into v_newest from public.research_runs r
  where r.task_id = new.task_id and r.status in ('done', 'failed')
  order by r.created_at desc, r.id desc limit 1;

  select r.id into v_earlier from public.research_runs r
  where r.task_id = new.task_id and r.status = 'done' and r.id is distinct from v_newest
  order by r.created_at desc, r.id desc limit 1;

  delete from public.research_runs r
  where r.task_id = new.task_id
    and r.status in ('done', 'failed')
    and r.id is distinct from v_newest
    and r.id is distinct from v_earlier
    and r.chosen_index is null;
  return null;
end;
$$;

revoke execute on function public.research_runs_finished() from public, anon, authenticated, service_role;
revoke execute on function public.research_runs_prune() from public, anon, authenticated, service_role;

create trigger research_runs_set_finished_at
  before update of status on public.research_runs
  for each row execute function public.research_runs_finished();

create trigger research_runs_keep_two
  after update of status on public.research_runs
  for each row
  when (new.status in ('done', 'failed') and old.status not in ('done', 'failed'))
  execute function public.research_runs_prune();

-- --- The daily cap -----------------------------------------------------------------------------

create table public.research_usage (
  owner_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  runs smallint not null default 0 check (runs >= 0),
  primary key (owner_id, day)
);
comment on table public.research_usage is 'S-28: research runs started per owner and local day (the cap is 20). Written only by start_research.';

alter table public.research_usage enable row level security;

create policy "owner can read own research usage"
  on public.research_usage for select
  to authenticated
  using (owner_id = (select auth.uid()));

revoke insert, update, delete, truncate on public.research_usage from anon, authenticated;
revoke all on public.research_usage from anon;

-- --- The owner's calls -------------------------------------------------------------------------

-- Queues a research run on one of the owner's live tasks; the app then calls task-research with
-- the returned id (the sweep catches it otherwise). Nearby needs a home area; one run at a time
-- per task; at most 20 runs a day, counted on the owner's local day.
create function public.start_research(p_task uuid, p_kind text, p_query text default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := auth.uid();
  v_query text := nullif(btrim(regexp_replace(coalesce(p_query, ''), '\s+', ' ', 'g')), '');
  v_today date;
  v_runs integer;
  v_id uuid;
begin
  if v_owner is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('nearby', 'products', 'topic') then
    raise exception 'unknown research kind: %', p_kind using errcode = '22023';
  end if;
  if char_length(coalesce(v_query, '')) > 300 then
    raise exception 'Keep "what to look for" under 300 characters.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.tasks t where t.id = p_task and t.owner_id = v_owner and t.deleted_at is null
  ) then
    raise exception 'no such task' using errcode = 'P0002';
  end if;
  if p_kind = 'nearby' and not exists (
    select 1 from public.owner_settings s where s.owner_id = v_owner and s.home_area is not null
  ) then
    raise exception 'Set your home area in Account to research nearby places.' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.research_runs r where r.task_id = p_task and r.status in ('queued', 'running')
  ) then
    raise exception 'This task is already being researched.' using errcode = '55000';
  end if;

  v_today := sync.owner_today(v_owner);
  -- A week of counters is plenty; older days are never read.
  delete from public.research_usage u where u.owner_id = v_owner and u.day < v_today - 7;
  insert into public.research_usage as u (owner_id, day, runs) values (v_owner, v_today, 1)
  on conflict (owner_id, day) do update set runs = u.runs + 1
  returning u.runs into v_runs;
  if v_runs > 20 then
    raise exception 'Today''s 20 research runs are used up. Research again tomorrow.' using errcode = '54000';
  end if;

  begin
    insert into public.research_runs (owner_id, task_id, kind, query)
    values (v_owner, p_task, p_kind, v_query)
    returning id into v_id;
  exception when unique_violation then
    raise exception 'This task is already being researched.' using errcode = '55000';
  end;
  return v_id;
end;
$$;
comment on function public.start_research(uuid, text, text) is 'S-28: queues a research run on the owner''s task (cap 20 a day, one at a time per task); returns its id.';

-- Picks option p_index (0-based) of a done nearby or products run, or clears the pick with null.
-- A pick on one run clears the pick on the task's other runs.
create function public.choose_research_option(p_run uuid, p_index smallint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := auth.uid();
  v_run public.research_runs;
  v_count integer;
begin
  if v_owner is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  select * into v_run from public.research_runs r
  where r.id = p_run and r.owner_id = v_owner and r.status = 'done'
  for update;
  if not found then
    raise exception 'no such finished research run' using errcode = 'P0002';
  end if;

  if p_index is null then
    update public.research_runs r set chosen_index = null where r.id = p_run;
    return;
  end if;

  if v_run.kind not in ('nearby', 'products') then
    raise exception 'only nearby and product options can be picked' using errcode = '22023';
  end if;
  v_count := case when jsonb_typeof(v_run.result -> 'options') = 'array' then jsonb_array_length(v_run.result -> 'options') else 0 end;
  if p_index < 0 or p_index >= v_count then
    raise exception 'no option %', p_index using errcode = '22023';
  end if;

  update public.research_runs r set chosen_index = null
  where r.task_id = v_run.task_id and r.id <> p_run and r.chosen_index is not null;
  update public.research_runs r set chosen_index = p_index where r.id = p_run;
end;
$$;
comment on function public.choose_research_option(uuid, smallint) is 'S-28: pins (or, with null, unpins) an option of a done research run; one pick per task.';

revoke execute on function public.start_research(uuid, text, text) from public, anon, service_role;
revoke execute on function public.choose_research_option(uuid, smallint) from public, anon, service_role;
grant execute on function public.start_research(uuid, text, text) to authenticated;
grant execute on function public.choose_research_option(uuid, smallint) to authenticated;

-- --- The function's claim ----------------------------------------------------------------------

-- Moves runs to 'running' for one task-research call and returns them. Without p_sweep: only
-- p_run. With p_sweep: up to 3 runs, oldest first, after failing runs that went stale on their
-- retry. Eligible: queued, or running with a claim older than 3 minutes on the first attempt.
-- Skips rows another call has locked, so device and sweep never run the same run twice.
create function public.claim_research(p_run uuid default null, p_sweep boolean default false)
returns setof public.research_runs
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_sweep then
    update public.research_runs r set
      status = 'failed',
      error = coalesce(r.error, 'Research didn''t finish in time.')
    where r.status = 'running' and r.claimed_at < now() - interval '3 minutes' and r.attempt >= 2;
  elsif p_run is null then
    raise exception 'name a run, or sweep' using errcode = '22023';
  end if;

  return query
    update public.research_runs r set
      status = 'running',
      attempt = r.attempt + 1,
      claimed_at = now()
    where r.id in (
      select c.id from public.research_runs c
      where (p_sweep or c.id = p_run)
        and (c.status = 'queued'
             or (c.status = 'running' and c.claimed_at < now() - interval '3 minutes' and c.attempt < 2))
      order by c.created_at
      limit case when p_sweep then 3 else 1 end
      for update skip locked
    )
    returning r.*;
end;
$$;
comment on function public.claim_research(uuid, boolean) is 'S-28: the task-research function''s atomic claim (service role only).';

revoke execute on function public.claim_research(uuid, boolean) from public, anon, authenticated;
grant execute on function public.claim_research(uuid, boolean) to service_role;

-- --- The sweep ---------------------------------------------------------------------------------

-- Called by pg_cron. Posts to the task-research function (which writes job_runs itself, a
-- heartbeat even with nothing to do). Without the Vault secrets `kairos_task_research_url` and
-- `kairos_cron_secret` it records a failed run instead.
create function jobs.research_sweep()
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
  delete from public.job_runs where job_name = 'research-sweep' and finished_at < now() - interval '14 days';

  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'kairos_task_research_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'kairos_cron_secret';

  if v_url is null or v_secret is null then
    insert into public.job_runs (owner_id, job_name, status, detail, started_at)
    select u.id, 'research-sweep', 'failed', 'Not set up: Vault secrets kairos_task_research_url and kairos_cron_secret are missing', now()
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

revoke execute on function jobs.research_sweep() from public;

select cron.schedule('research-sweep', '*/5 * * * *', 'select jobs.research_sweep()');
