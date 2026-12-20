-- S-06 review fixes (impl-review 2026-12-20).
-- F2: one time zone helper with the Europe/Warsaw fallback, used by both sync.owner_today and the
-- owner-move trigger, so an invalid stored zone can never make an owner's due-date move fail.
-- F7: the roll-over's job_runs rows get the real finish time (the column default is the
-- transaction's start, earlier than started_at).
-- F8: sync.owner_today revokes execute like its sibling sync functions.

-- The owner's settings time zone when Postgres knows it, else Europe/Warsaw.
create function sync.owner_time_zone(p_owner uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz text;
begin
  select s.time_zone into v_tz from public.owner_settings s where s.id = p_owner;
  if v_tz is null then
    return 'Europe/Warsaw';
  end if;
  begin
    perform now() at time zone v_tz;
    return v_tz;
  exception when invalid_parameter_value then
    return 'Europe/Warsaw';
  end;
end;
$$;

revoke execute on function sync.owner_time_zone(uuid) from public, anon, service_role;

create or replace function sync.owner_today(p_owner uuid)
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select (now() at time zone sync.owner_time_zone(p_owner))::date;
$$;

revoke execute on function sync.owner_today(uuid) from public, anon, service_role;

create or replace function public.record_owner_postponement()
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
    and (p.created_at at time zone sync.owner_time_zone(new.owner_id))::date = v_today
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

create or replace function jobs.rollover_overdue()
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
      insert into public.job_runs (owner_id, job_name, status, detail, started_at, finished_at)
      values (v_owner, 'rollover', 'ok',
              case when v_moved = 0 then 'Nothing overdue'
                   else 'Moved ' || v_moved || ' overdue task' || case when v_moved = 1 then '' else 's' end || ' to today' end,
              v_started, clock_timestamp());
    exception when others then
      insert into public.job_runs (owner_id, job_name, status, detail, started_at, finished_at)
      values (v_owner, 'rollover', 'failed', 'Roll-over failed: ' || sqlerrm, v_started, clock_timestamp());
    end;
  end loop;
end;
$$;
