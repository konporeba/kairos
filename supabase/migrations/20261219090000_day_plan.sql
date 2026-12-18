-- S-05 phase 1: what the day planner needs, synced like lists and tags.
--
-- * owner_settings gains the owner's work day and best hours (synced as entity "setting";
--   its row id is the owner id).
-- * meetings: busy blocks per day, typed in or read from a calendar screenshot.
-- * day_plans: one per day; the owner's approved task order, pinned times and approval time.
--   The device builds the plan from these; tasks themselves are never changed by the plan.
--
-- No cross-field checks (start before end): two devices may each edit one end of a range,
-- and a merged row that broke a check would block the outbox. The device validates what the
-- owner types and the planner ignores ranges that make no sense.

-- --- Settings --------------------------------------------------------------------------------

alter table public.owner_settings
  add column id uuid generated always as (owner_id) stored,
  add column work_start time not null default '08:00',
  add column work_end time not null default '17:00',
  add column best_start time not null default '08:00',
  add column best_end time not null default '11:00',
  add column field_edited_at jsonb not null default '{}',
  add column field_source jsonb not null default '{}';

create unique index owner_settings_id_idx on public.owner_settings (id);
create index owner_settings_updated_at_idx on public.owner_settings (owner_id, updated_at);

-- A setting change must name the signed-in owner's row (row_id = owner id). The row is created
-- on the first change when it does not exist yet.
create function sync.apply_setting_change(change jsonb)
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
  perform sync.check_change(change, array['work_start', 'work_end', 'best_start', 'best_end'], 'setting');
  if v_id is distinct from auth.uid() then
    raise exception 'a setting change must name the signed-in owner' using errcode = '42501';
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
      field_edited_at = s.field_edited_at || sync.stamp(v_apply, v_at),
      field_source    = s.field_source || sync.stamp(v_apply, v_src)
    where s.owner_id = v_id;
  end if;
  return v_id;
end;
$$;

-- --- Meetings --------------------------------------------------------------------------------

create table public.meetings (
  id uuid primary key,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  plan_date date not null,
  starts_at time not null,
  ends_at time not null,
  title text not null default '',
  source text not null default 'owner' check (source in ('owner', 'screenshot')),
  deleted_at timestamptz,
  field_edited_at jsonb not null default '{}',
  field_source jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table public.meetings is 'Busy blocks per day for the day plan (S-05): typed in, or read from a work-calendar screenshot.';

create index meetings_owner_updated_at_idx on public.meetings (owner_id, updated_at);
create index meetings_owner_date_idx on public.meetings (owner_id, plan_date);

create trigger meetings_set_updated_at before update on public.meetings
  for each row execute function public.set_updated_at();

alter table public.meetings enable row level security;

create policy "owner can read own meetings" on public.meetings for select to authenticated
  using (owner_id = (select auth.uid()));
create policy "owner can insert own meetings" on public.meetings for insert to authenticated
  with check (owner_id = (select auth.uid()));
create policy "owner can update own meetings" on public.meetings for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

-- No delete policy: meetings are soft-deleted through deleted_at.

-- A title is trimmed and capped at 200 characters; an unknown source is the owner's.
create function sync.meeting_title(value jsonb)
returns text
language sql
immutable
set search_path = ''
as $$ select left(btrim(coalesce(value #>> '{}', '')), 200) $$;

create function sync.meeting_source(value jsonb)
returns text
language sql
immutable
set search_path = ''
as $$ select case when value #>> '{}' = 'screenshot' then 'screenshot' else 'owner' end $$;

create function sync.apply_meeting_change(change jsonb)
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
  perform sync.check_change(change, array['plan_date', 'starts_at', 'ends_at', 'title', 'source', 'deleted_at'], 'meeting');

  select m.field_edited_at, m.field_source into v_stamps, v_sources
  from public.meetings m where m.id = v_id for update;

  if not found then
    if not (v_fields ? 'plan_date' and v_fields ? 'starts_at' and v_fields ? 'ends_at') then
      raise exception 'a new meeting needs plan_date, starts_at and ends_at' using errcode = '22023';
    end if;
    insert into public.meetings (id, owner_id, plan_date, starts_at, ends_at, title, source, deleted_at, field_edited_at, field_source)
    values (
      v_id, auth.uid(),
      (v_fields ->> 'plan_date')::date,
      (v_fields ->> 'starts_at')::time,
      (v_fields ->> 'ends_at')::time,
      sync.meeting_title(v_fields -> 'title'),
      sync.meeting_source(v_fields -> 'source'),
      (v_fields ->> 'deleted_at')::timestamptz,
      sync.stamp(v_fields, v_at), sync.stamp(v_fields, v_src)
    );
    return v_id;
  end if;

  v_apply := sync.winning_fields(change, v_stamps, v_sources);
  if v_apply <> '{}' then
    update public.meetings m set
      plan_date  = case when v_apply ? 'plan_date' then (v_apply ->> 'plan_date')::date else m.plan_date end,
      starts_at  = case when v_apply ? 'starts_at' then (v_apply ->> 'starts_at')::time else m.starts_at end,
      ends_at    = case when v_apply ? 'ends_at' then (v_apply ->> 'ends_at')::time else m.ends_at end,
      title      = case when v_apply ? 'title' then sync.meeting_title(v_apply -> 'title') else m.title end,
      source     = case when v_apply ? 'source' then sync.meeting_source(v_apply -> 'source') else m.source end,
      deleted_at = case when v_apply ? 'deleted_at' then (v_apply ->> 'deleted_at')::timestamptz else m.deleted_at end,
      field_edited_at = m.field_edited_at || sync.stamp(v_apply, v_at),
      field_source    = m.field_source || sync.stamp(v_apply, v_src)
    where m.id = v_id;
  end if;
  return v_id;
end;
$$;

-- --- Day plans -------------------------------------------------------------------------------

-- The device derives a day plan's id from the owner and the date, so two devices planning the
-- same day offline write to one row; the unique index is a safety net.
create table public.day_plans (
  id uuid primary key,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  plan_date date not null,
  task_order uuid[] not null default '{}',
  pins jsonb not null default '{}',
  approved_at timestamptz,
  field_edited_at jsonb not null default '{}',
  field_source jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, plan_date)
);
comment on table public.day_plans is 'The owner''s choices for one day''s plan (S-05): approved task order, pinned times ({task id: "HH:MM"}), approval time.';
comment on column public.day_plans.pins is 'Task id → pinned start "HH:MM"; anything else is dropped.';

create index day_plans_owner_updated_at_idx on public.day_plans (owner_id, updated_at);

create trigger day_plans_set_updated_at before update on public.day_plans
  for each row execute function public.set_updated_at();

alter table public.day_plans enable row level security;

create policy "owner can read own day plans" on public.day_plans for select to authenticated
  using (owner_id = (select auth.uid()));
create policy "owner can insert own day plans" on public.day_plans for insert to authenticated
  with check (owner_id = (select auth.uid()));
create policy "owner can update own day plans" on public.day_plans for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

-- Pins as an object of uuid → "HH:MM" (24 h); entries that are not are dropped, a non-object
-- is empty (normalised, never rejected).
create function sync.plan_pins(value jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(e.key, e.value), '{}')
  from jsonb_each(case when jsonb_typeof(value) = 'object' then value else '{}' end) as e
  where sync.uuid_or_null(e.key) is not null
    and jsonb_typeof(e.value) = 'string'
    and (e.value #>> '{}') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
$$;

create function sync.apply_day_plan_change(change jsonb)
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
  perform sync.check_change(change, array['plan_date', 'task_order', 'pins', 'approved_at'], 'day plan');

  select p.field_edited_at, p.field_source into v_stamps, v_sources
  from public.day_plans p where p.id = v_id for update;

  if not found then
    if not (v_fields ? 'plan_date') then
      raise exception 'a new day plan needs plan_date' using errcode = '22023';
    end if;
    insert into public.day_plans (id, owner_id, plan_date, task_order, pins, approved_at, field_edited_at, field_source)
    values (
      v_id, auth.uid(),
      (v_fields ->> 'plan_date')::date,
      sync.uuid_set(v_fields -> 'task_order'),
      sync.plan_pins(v_fields -> 'pins'),
      (v_fields ->> 'approved_at')::timestamptz,
      sync.stamp(v_fields, v_at), sync.stamp(v_fields, v_src)
    );
    return v_id;
  end if;

  v_apply := sync.winning_fields(change, v_stamps, v_sources);
  if v_apply <> '{}' then
    update public.day_plans p set
      -- A plan belongs to its day: plan_date never moves once set.
      task_order  = case when v_apply ? 'task_order' then sync.uuid_set(v_apply -> 'task_order') else p.task_order end,
      pins        = case when v_apply ? 'pins' then sync.plan_pins(v_apply -> 'pins') else p.pins end,
      approved_at = case when v_apply ? 'approved_at' then (v_apply ->> 'approved_at')::timestamptz else p.approved_at end,
      field_edited_at = p.field_edited_at || sync.stamp(v_apply - 'plan_date', v_at),
      field_source    = p.field_source || sync.stamp(v_apply - 'plan_date', v_src)
    where p.id = v_id;
  end if;
  return v_id;
end;
$$;

revoke execute on function sync.apply_setting_change(jsonb) from public, anon, service_role;
revoke execute on function sync.meeting_title(jsonb) from public, anon, service_role;
revoke execute on function sync.meeting_source(jsonb) from public, anon, service_role;
revoke execute on function sync.apply_meeting_change(jsonb) from public, anon, service_role;
revoke execute on function sync.plan_pins(jsonb) from public, anon, service_role;
revoke execute on function sync.apply_day_plan_change(jsonb) from public, anon, service_role;
grant execute on function sync.apply_setting_change(jsonb) to authenticated;
grant execute on function sync.meeting_title(jsonb) to authenticated;
grant execute on function sync.meeting_source(jsonb) to authenticated;
grant execute on function sync.apply_meeting_change(jsonb) to authenticated;
grant execute on function sync.plan_pins(jsonb) to authenticated;
grant execute on function sync.apply_day_plan_change(jsonb) to authenticated;

-- --- The one write entry point, now with settings, meetings and day plans ------------------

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
    'day_plan', coalesce((select jsonb_agg(to_jsonb(p)) from public.day_plans p where p.id = any (v_plan_ids)), '[]')
  );
end;
$$;
