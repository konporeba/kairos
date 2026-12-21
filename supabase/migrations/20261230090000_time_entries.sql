-- S-19 phase 1: the time log for learned estimates (FR-016, FR-026).
--
-- * time_entries: one row per timer run (started_at; ended_at when stopped; minutes when the
--   owner entered the real time for a long run) or per answer to "how long did this take?"
--   (minutes). The device writes them through apply_changes; the AI never does.
-- * A running timer is a row with no end, so it survives closing the app and shows on every
--   device. One timer at a time: an open run that starts closes the owner's other open runs
--   (capped at 4 hours after their start), on any device, offline ones included.
--
-- Values are normalised, not rejected (an end before the start becomes the start; minutes out
-- of 1..1440 become null), so a merged row never blocks the outbox; the only refusals are a
-- missing task, a new row missing what its kind needs, a changed task or kind, and the AI.

create table public.time_entries (
  id uuid primary key,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  task_id uuid not null references public.tasks (id) on delete cascade,
  kind text not null check (kind in ('timer', 'answer')),
  -- Timer: when it started. Answer: when it was given.
  started_at timestamptz not null,
  ended_at timestamptz,
  minutes integer check (minutes between 1 and 1440),
  field_edited_at jsonb not null default '{}',
  field_source jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (kind = 'timer' or minutes is not null),
  check (kind = 'timer' or ended_at is null)
);
comment on table public.time_entries is 'Time spent on tasks (S-19): timer runs (no ended_at while running) and answers to "how long did this take?" (minutes).';
comment on column public.time_entries.minutes is 'Answer: the minutes given. Timer: the real time the owner entered for a run over 4 hours (else null).';

create index time_entries_owner_updated_at_idx on public.time_entries (owner_id, updated_at);
create index time_entries_task_idx on public.time_entries (task_id);
create index time_entries_open_timer_idx on public.time_entries (owner_id) where kind = 'timer' and ended_at is null;

create trigger time_entries_set_updated_at before update on public.time_entries
  for each row execute function public.set_updated_at();

alter table public.time_entries enable row level security;

create policy "owner can read own time entries" on public.time_entries for select to authenticated
  using (owner_id = (select auth.uid()));
create policy "owner can insert own time entries" on public.time_entries for insert to authenticated
  with check (owner_id = (select auth.uid()));
create policy "owner can update own time entries" on public.time_entries for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

-- No delete policy and no delete grant: entries go when their task is deleted for good.
-- Writes are column-limited: a run's task, kind and start never change.
revoke all on public.time_entries from anon, authenticated;
grant select on public.time_entries to authenticated;
grant insert (id, task_id, kind, started_at, ended_at, minutes, field_edited_at, field_source) on public.time_entries to authenticated;
grant update (ended_at, minutes, field_edited_at, field_source) on public.time_entries to authenticated;

-- Minutes as stored: a whole number in 1..1440, else null.
create function sync.entry_minutes(value jsonb)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case
    when jsonb_typeof(value) = 'number' and round((value #>> '{}')::numeric) between 1 and 1440
      then round((value #>> '{}')::numeric)::integer
  end
$$;

create function sync.apply_time_entry_change(change jsonb)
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
    -- The owner's own live task only (RLS hides other owners' tasks).
    if not exists (select 1 from public.tasks t where t.id = sync.uuid_or_null(v_fields ->> 'task_id')) then
      raise exception 'time can only be logged on your own task' using errcode = '42501';
    end if;
    -- (greatest() skips nulls: an open run must stay open.)
    v_end := case when v_kind = 'timer' and v_fields ->> 'ended_at' is not null
                  then greatest((v_fields ->> 'ended_at')::timestamptz, v_start) end;

    -- One timer at a time: a newer open run elsewhere closes this one at its start; this one
    -- closes the owner's older open runs (each capped at 4 hours after it started).
    if v_kind = 'timer' and v_end is null then
      select min(e.started_at) into v_later
      from public.time_entries e
      where e.kind = 'timer' and e.ended_at is null and e.started_at > v_start;
      if v_later is not null then
        v_end := least(v_later, v_start + interval '4 hours');
      end if;
      update public.time_entries e set
        ended_at = least(v_start, e.started_at + interval '4 hours'),
        field_edited_at = e.field_edited_at || jsonb_build_object('ended_at', v_at),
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

revoke execute on function sync.entry_minutes(jsonb) from public, anon, service_role;
revoke execute on function sync.apply_time_entry_change(jsonb) from public, anon, service_role;
grant execute on function sync.entry_minutes(jsonb) to authenticated;
grant execute on function sync.apply_time_entry_change(jsonb) to authenticated;

-- --- The one write entry point, now with time entries --------------------------------------

create or replace function public.apply_changes(changes jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  change jsonb;
  v_task_ids uuid[] := '{}';
  v_folder_ids uuid[] := '{}';
  v_list_ids uuid[] := '{}';
  v_tag_ids uuid[] := '{}';
  v_ai_ids uuid[] := '{}';
  v_setting_ids uuid[] := '{}';
  v_meeting_ids uuid[] := '{}';
  v_plan_ids uuid[] := '{}';
  v_week_ids uuid[] := '{}';
  v_note_ids uuid[] := '{}';
  v_entry_ids uuid[] := '{}';
begin
  if changes is null or jsonb_typeof(changes) <> 'array' then
    raise exception 'changes must be a JSON array' using errcode = '22023';
  end if;

  for change in select value from jsonb_array_elements(changes) loop
    case change ->> 'entity'
      when 'task' then v_task_ids := v_task_ids || sync.apply_task_change(change);
      when 'folder' then v_folder_ids := v_folder_ids || sync.apply_folder_change(change);
      when 'list' then v_list_ids := v_list_ids || sync.apply_list_change(change);
      when 'tag' then v_tag_ids := v_tag_ids || sync.apply_tag_change(change);
      when 'ai_change' then v_ai_ids := v_ai_ids || sync.apply_ai_change_change(change);
      when 'setting' then v_setting_ids := v_setting_ids || sync.apply_setting_change(change);
      when 'meeting' then v_meeting_ids := v_meeting_ids || sync.apply_meeting_change(change);
      when 'day_plan' then v_plan_ids := v_plan_ids || sync.apply_day_plan_change(change);
      when 'week_plan' then v_week_ids := v_week_ids || sync.apply_week_plan_change(change);
      when 'meeting_note' then v_note_ids := v_note_ids || sync.apply_meeting_note_change(change);
      when 'time_entry' then v_entry_ids := v_entry_ids || sync.apply_time_entry_change(change);
      else
        raise exception 'unknown entity: %', coalesce(change ->> 'entity', '(none)') using errcode = '22023';
    end case;
  end loop;

  return jsonb_build_object(
    'task', coalesce((select jsonb_agg(to_jsonb(t)) from public.tasks t where t.id = any (v_task_ids)), '[]'),
    'folder', coalesce((select jsonb_agg(to_jsonb(f)) from public.folders f where f.id = any (v_folder_ids)), '[]'),
    'list', coalesce((select jsonb_agg(to_jsonb(l)) from public.lists l where l.id = any (v_list_ids)), '[]'),
    'tag', coalesce((select jsonb_agg(to_jsonb(g)) from public.tags g where g.id = any (v_tag_ids)), '[]'),
    'ai_change', coalesce((select jsonb_agg(to_jsonb(a)) from public.ai_changes a where a.id = any (v_ai_ids)), '[]'),
    'setting', coalesce((select jsonb_agg(to_jsonb(s)) from public.owner_settings s where s.id = any (v_setting_ids)), '[]'),
    'meeting', coalesce((select jsonb_agg(to_jsonb(m)) from public.meetings m where m.id = any (v_meeting_ids)), '[]'),
    'day_plan', coalesce((select jsonb_agg(to_jsonb(p)) from public.day_plans p where p.id = any (v_plan_ids)), '[]'),
    'week_plan', coalesce((select jsonb_agg(to_jsonb(w)) from public.week_plans w where w.id = any (v_week_ids)), '[]'),
    'meeting_note', coalesce((select jsonb_agg(to_jsonb(n)) from public.meeting_notes n where n.id = any (v_note_ids)), '[]'),
    -- The closed-elsewhere runs come back with the next incremental fetch (their updated_at moved).
    'time_entry', coalesce((select jsonb_agg(to_jsonb(e)) from public.time_entries e where e.id = any (v_entry_ids)), '[]')
  );
end;
$$;
