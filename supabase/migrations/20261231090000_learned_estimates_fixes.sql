-- S-19 review fixes (context/changes/learned-estimates/reviews/impl-review.md).
--
-- F1: estimates learn from completed tasks, but the device keeps completed tasks for 7 days
-- only. tasks.has_time marks tasks with logged time, so the device can keep those for a year
-- (as history for estimates; screens still show only the last week of completed tasks). Set by
-- the server when time is logged, never by a client.
--
-- sync.apply_time_entry_change is redefined (grants are kept by create or replace):
-- * F2: a missing task is refused as bad data (22023), not as a permission error (42501, an
--   HTTP 403 the device retries forever, holding up every later change).
-- * F3: closing an older open run is stamped with that run's start, so a real stop of it that
--   arrives later from an offline device still wins.
-- * F5: one owner's timer starts are serialised with a transaction lock.

alter table public.tasks add column has_time boolean not null default false;
comment on column public.tasks.has_time is 'Time was logged on the task (S-19): the device keeps it for a year, for learned estimates. Set by a trigger on time_entries.';

-- Clients never update it (tasks have column-limited update grants) and apply_changes never
-- names it. A direct insert could set it on the owner's own new task: that only keeps the task
-- on the device longer.

create function sync.mark_task_has_time()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- The owner's own task only; bumping updated_at lets every device fetch it again.
  update public.tasks set has_time = true
  where id = new.task_id and owner_id = new.owner_id and not has_time;
  return null;
end;
$$;
revoke execute on function sync.mark_task_has_time() from public, anon, authenticated, service_role;

create trigger time_entries_mark_task after insert on public.time_entries
  for each row execute function sync.mark_task_has_time();

update public.tasks t set has_time = true
where not t.has_time and exists (select 1 from public.time_entries e where e.task_id = t.id);

create or replace function sync.apply_time_entry_change(change jsonb)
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
  v_row public.time_entries;
  v_apply jsonb;
  v_kind text;
  v_start timestamptz;
  v_end timestamptz;
  v_minutes integer;
  v_later timestamptz;
begin
  perform sync.check_change(change, array['task_id', 'kind', 'started_at', 'ended_at', 'minutes'], 'time entry');
  if coalesce(change ->> 'source', 'owner') <> 'owner' then
    raise exception 'only the owner logs time' using errcode = '42501';
  end if;

  select * into v_row from public.time_entries e where e.id = v_id for update;

  if not found then
    v_kind := v_fields ->> 'kind';
    v_start := (v_fields ->> 'started_at')::timestamptz;
    v_minutes := sync.entry_minutes(v_fields -> 'minutes');
    if v_kind is null or v_kind not in ('timer', 'answer') or v_start is null then
      raise exception 'a new time entry needs kind (timer or answer) and started_at' using errcode = '22023';
    end if;
    if v_kind = 'answer' and v_minutes is null then
      raise exception 'an answer needs minutes from 1 to 1440' using errcode = '22023';
    end if;
    -- The owner's own task only (RLS hides other owners' tasks). Refused as bad data (22023),
    -- so the device sets this change aside instead of retrying it forever (F2).
    if not exists (select 1 from public.tasks t where t.id = sync.uuid_or_null(v_fields ->> 'task_id')) then
      raise exception 'time can only be logged on your own task' using errcode = '22023';
    end if;
    -- (greatest() skips nulls: an open run must stay open.)
    v_end := case when v_kind = 'timer' and v_fields ->> 'ended_at' is not null
                  then greatest((v_fields ->> 'ended_at')::timestamptz, v_start) end;

    -- One timer at a time: a newer open run elsewhere closes this one at its start; this one
    -- closes the owner's older open runs (each capped at 4 hours after it started).
    if v_kind = 'timer' and v_end is null then
      -- One owner's timer starts are applied one at a time, so two devices starting at the same
      -- moment cannot both stay open (F5).
      perform pg_advisory_xact_lock(hashtext('time_entries:' || auth.uid()::text));
      select min(e.started_at) into v_later
      from public.time_entries e
      where e.kind = 'timer' and e.ended_at is null and e.started_at > v_start;
      if v_later is not null then
        v_end := least(v_later, v_start + interval '4 hours');
      end if;
      -- Stamped with the closed run's own start, so a real stop of it (always later) still wins
      -- when it arrives from an offline device (F3).
      update public.time_entries e set
        ended_at = least(v_start, e.started_at + interval '4 hours'),
        field_edited_at = e.field_edited_at || jsonb_build_object('ended_at', to_jsonb(e.started_at)),
        field_source    = e.field_source || jsonb_build_object('ended_at', 'owner')
      where e.kind = 'timer' and e.ended_at is null and e.started_at <= v_start and e.id <> v_id;
    end if;

    -- owner_id comes from its default, auth.uid().
    insert into public.time_entries (id, task_id, kind, started_at, ended_at, minutes, field_edited_at, field_source)
    values (
      v_id, (v_fields ->> 'task_id')::uuid, v_kind, v_start, v_end, v_minutes,
      sync.stamp(v_fields, v_at), sync.stamp(v_fields, v_src)
    );
    return v_id;
  end if;

  if v_fields ? 'task_id' and sync.uuid_or_null(v_fields ->> 'task_id') is distinct from v_row.task_id then
    raise exception 'a time entry''s task cannot change' using errcode = '22023';
  end if;
  if v_fields ? 'kind' and v_fields ->> 'kind' is distinct from v_row.kind then
    raise exception 'a time entry''s kind cannot change' using errcode = '22023';
  end if;

  -- Only the end (timers) and the minutes change; a stopped run never runs again.
  v_apply := sync.winning_fields(change, v_row.field_edited_at, v_row.field_source) - 'task_id' - 'kind' - 'started_at';
  if v_row.kind = 'answer' then
    v_apply := v_apply - 'ended_at';
    if v_apply ? 'minutes' and sync.entry_minutes(v_apply -> 'minutes') is null then
      v_apply := v_apply - 'minutes';
    end if;
  end if;
  if v_apply ? 'ended_at' and v_apply ->> 'ended_at' is null then
    v_apply := v_apply - 'ended_at';
  end if;

  if v_apply <> '{}' then
    update public.time_entries e set
      ended_at = case when v_apply ? 'ended_at'
                   then greatest((v_apply ->> 'ended_at')::timestamptz, e.started_at) else e.ended_at end,
      minutes  = case when v_apply ? 'minutes' then sync.entry_minutes(v_apply -> 'minutes') else e.minutes end,
      field_edited_at = e.field_edited_at || sync.stamp(v_apply, v_at),
      field_source    = e.field_source || sync.stamp(v_apply, v_src)
    where e.id = v_id;
  end if;
  return v_id;
end;
$$;
