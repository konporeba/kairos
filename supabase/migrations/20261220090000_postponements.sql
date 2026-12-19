-- S-06 phase 1: postponements and the nightly overdue roll-over (FR-024, FR-028).
-- Not destructive: adds a table, a trigger and a scheduled job. Tasks change only when the job runs.
--
-- * postponements: one row per slip of a task's due date to a later day, written by the server
--   only, so the counts can't be edited from a device. kind 'auto' = the roll-over moved it
--   (linked to its ai_changes row); kind 'owner' = the owner moved it later.
-- * Owner moves (trigger on tasks): moving a due date the owner sets to a later day records a
--   postponement. Moving it earlier, changing only the time, or clearing it records nothing.
--   "Move to…" on a task rolled over today replaces that roll-over instead (owner decision
--   2026-12-19): still one postponement, its to_date the date the owner chose.
-- * Roll-over (jobs.rollover_overdue, hourly): once the owner's day (settings time zone) has
--   begun, every open, live task due before today gets today as its due date (time kept),
--   logged in ai_changes (model 'rollover', before/after) and counted as an 'auto'
--   postponement. A task due 3 days ago counts once, with 3 days. This is the named exception
--   to "the AI never overwrites a date the owner set" (AGENTS.md). One job_runs row per owner.

-- --- Postponements -------------------------------------------------------------------------

create table public.postponements (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  task_id uuid not null references public.tasks (id) on delete cascade,
  from_date date not null,
  to_date date not null,
  kind text not null check (kind in ('owner', 'auto')),
  reason text,
  ai_change_id uuid references public.ai_changes (id) on delete set null,
  rescheduled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint postponements_later check (to_date > from_date)
);

comment on table public.postponements is 'Each slip of a task''s due date to a later day: by the nightly roll-over (auto) or by the owner (owner). Server-written.';
comment on column public.postponements.rescheduled_at is 'When the owner chose another date for this roll-over on its day (Move to…); to_date is then that date.';

create index postponements_owner_updated_at_idx on public.postponements (owner_id, updated_at);
create index postponements_task_idx on public.postponements (task_id, created_at desc);

create trigger postponements_set_updated_at before update on public.postponements
  for each row execute function public.set_updated_at();

alter table public.postponements enable row level security;

create policy "owner can read own postponements" on public.postponements for select to authenticated
  using (owner_id = (select auth.uid()));

revoke all on public.postponements from anon, authenticated;
grant select on public.postponements to authenticated;

-- The owner's today in their settings time zone (Europe/Warsaw when unset or unknown).
create function sync.owner_today(p_owner uuid)
returns date
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz text;
begin
  select s.time_zone into v_tz from public.owner_settings s where s.id = p_owner;
  begin
    return (now() at time zone coalesce(v_tz, 'Europe/Warsaw'))::date;
  exception when invalid_parameter_value then
    return (now() at time zone 'Europe/Warsaw')::date;
  end;
end;
$$;

revoke execute on function sync.owner_today(uuid) from public;

-- --- Owner moves ---------------------------------------------------------------------------

create function public.record_owner_postponement()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date;
  v_rollover uuid;
begin
  if old.due_date is null or new.due_date is null or new.due_date <= old.due_date
     or coalesce(new.field_source ->> 'due_date', '') <> 'owner' then
    return null;
  end if;

  -- "Move to…": the task was rolled over today and still sits on the date the roll-over chose.
  -- It replaces the AI's date once; a further move is the owner's own new postponement.
  v_today := sync.owner_today(new.owner_id);
  select p.id into v_rollover
  from public.postponements p
  where p.task_id = new.id
    and p.kind = 'auto'
    and p.to_date = old.due_date
    and p.rescheduled_at is null
    and (p.created_at at time zone coalesce(
           (select s.time_zone from public.owner_settings s where s.id = new.owner_id), 'Europe/Warsaw'))::date = v_today
    and not exists (
      select 1 from public.postponements later
      where later.task_id = p.task_id and later.created_at > p.created_at
    )
  order by p.created_at desc
  limit 1;

  if v_rollover is not null then
    update public.postponements set to_date = new.due_date, rescheduled_at = now() where id = v_rollover;
  else
    insert into public.postponements (owner_id, task_id, from_date, to_date, kind)
    values (new.owner_id, new.id, old.due_date, new.due_date, 'owner');
  end if;
  return null;
end;
$$;

revoke execute on function public.record_owner_postponement() from public, anon, authenticated;

create trigger tasks_record_owner_postponement after update of due_date on public.tasks
  for each row execute function public.record_owner_postponement();

-- --- Nightly roll-over -----------------------------------------------------------------------

create index tasks_open_due_idx on public.tasks (owner_id, due_date)
  where completed_at is null and deleted_at is null and due_date is not null;

-- Moves one owner's overdue open tasks to today; returns how many moved.
create function jobs.rollover_owner(p_owner uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := sync.owner_today(p_owner);
  v_now timestamptz := now();
  v_task record;
  v_change uuid;
  v_count integer := 0;
begin
  for v_task in
    select t.id, t.due_date from public.tasks t
    where t.owner_id = p_owner and t.completed_at is null and t.deleted_at is null
      and t.due_date < v_today
    order by t.due_date, t.id
    for update skip locked
  loop
    update public.tasks t set
      due_date = v_today,
      field_edited_at = t.field_edited_at || jsonb_build_object('due_date', to_jsonb(v_now)),
      field_source = t.field_source || jsonb_build_object('due_date', 'ai')
    where t.id = v_task.id;

    insert into public.ai_changes (owner_id, row_id, field, before, after, model, kind)
    values (p_owner, v_task.id, 'due_date', to_jsonb(v_task.due_date), to_jsonb(v_today), 'rollover', 'applied')
    returning id into v_change;

    insert into public.postponements (owner_id, task_id, from_date, to_date, kind, reason, ai_change_id)
    values (p_owner, v_task.id, v_task.due_date, v_today, 'auto',
            'Moved from ' || to_char(v_task.due_date, 'Dy FMDD Mon') || ' — not done', v_change);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

revoke execute on function jobs.rollover_owner(uuid) from public;

-- Called by pg_cron every hour. Each owner gets one job_runs row: ok with the count, or failed
-- with the error (that owner's moves are rolled back; other owners are unaffected).
create function jobs.rollover_overdue()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_started timestamptz;
  v_moved integer;
begin
  -- Overlapping runs: the second one does nothing (the first moves everything due).
  if not pg_try_advisory_xact_lock(hashtext('jobs.rollover_overdue')) then
    return;
  end if;

  -- Hourly: ~340 rows per owner in two weeks (the app reads only the latest).
  delete from public.job_runs where job_name = 'rollover' and finished_at < now() - interval '14 days';

  for v_owner in select u.id from auth.users u loop
    v_started := clock_timestamp();
    begin
      v_moved := jobs.rollover_owner(v_owner);
      insert into public.job_runs (owner_id, job_name, status, detail, started_at)
      values (v_owner, 'rollover', 'ok',
              case when v_moved = 0 then 'Nothing overdue'
                   else 'Moved ' || v_moved || ' overdue task' || case when v_moved = 1 then '' else 's' end || ' to today' end,
              v_started);
    exception when others then
      insert into public.job_runs (owner_id, job_name, status, detail, started_at)
      values (v_owner, 'rollover', 'failed', 'Roll-over failed: ' || sqlerrm, v_started);
    end;
  end loop;
end;
$$;

revoke execute on function jobs.rollover_overdue() from public;

select cron.schedule('rollover', '5 * * * *', 'select jobs.rollover_overdue()');
