-- S-09 phase 2: the owner's last week-plan approval, synced as entity "week_plan".
--
-- One row per owner (its id is the owner id, like owner_settings). It records what the owner
-- saw and left out when they last approved a week plan, so every device knows which tasks are
-- new since. The plan itself is built on the device; approving writes tasks' start dates as the
-- owner's changes. The AI never writes this row.
-- Additive only: a new, empty table, and apply_changes redefined to accept it.

create table public.week_plans (
  owner_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  id uuid generated always as (owner_id) stored,
  first_day date,
  approved_at timestamptz,
  task_ids uuid[] not null default '{}',
  left_out uuid[] not null default '{}',
  field_edited_at jsonb not null default '{}',
  field_source jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table public.week_plans is 'The owner''s last week-plan approval (S-09): first day, approval time, candidate task ids seen, ids left out.';
comment on column public.week_plans.task_ids is 'Every candidate task the owner saw at approval; a candidate not in it is new.';
comment on column public.week_plans.left_out is 'Candidate tasks the owner left out of the plan.';

create unique index week_plans_id_idx on public.week_plans (id);
create index week_plans_updated_at_idx on public.week_plans (owner_id, updated_at);

create trigger week_plans_set_updated_at before update on public.week_plans
  for each row execute function public.set_updated_at();

alter table public.week_plans enable row level security;

create policy "owner can read own week plan" on public.week_plans for select to authenticated
  using (owner_id = (select auth.uid()));
create policy "owner can insert own week plan" on public.week_plans for insert to authenticated
  with check (owner_id = (select auth.uid()));
create policy "owner can update own week plan" on public.week_plans for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

-- No delete policy: the row lives as long as the owner (removed by the auth.users cascade).

-- A week-plan change must name the signed-in owner's row (row_id = owner id) and come from the
-- owner. The row is created on the first change. Per field, the later edit wins.
create function sync.apply_week_plan_change(change jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid := (change ->> 'row_id')::uuid;
  v_at jsonb := to_jsonb((change ->> 'edited_at')::timestamptz);
  v_src jsonb := to_jsonb(coalesce(change ->> 'source', 'owner'));
  v_stamps jsonb;
  v_sources jsonb;
  v_apply jsonb;
begin
  perform sync.check_change(change, array['first_day', 'approved_at', 'task_ids', 'left_out'], 'week plan');
  if v_id is distinct from auth.uid() then
    raise exception 'a week plan change must name the signed-in owner' using errcode = '42501';
  end if;
  if coalesce(change ->> 'source', 'owner') = 'ai' then
    raise exception 'the AI may not change the week plan' using errcode = '22023';
  end if;

  select w.field_edited_at, w.field_source into v_stamps, v_sources
  from public.week_plans w where w.owner_id = v_id for update;

  if not found then
    insert into public.week_plans (owner_id, field_edited_at, field_source) values (v_id, '{}', '{}');
    v_stamps := '{}';
    v_sources := '{}';
  end if;

  v_apply := sync.winning_fields(change, v_stamps, v_sources);
  if v_apply <> '{}' then
    update public.week_plans w set
      first_day   = case when v_apply ? 'first_day' then (v_apply ->> 'first_day')::date else w.first_day end,
      approved_at = case when v_apply ? 'approved_at' then (v_apply ->> 'approved_at')::timestamptz else w.approved_at end,
      task_ids    = case when v_apply ? 'task_ids' then sync.uuid_set(v_apply -> 'task_ids') else w.task_ids end,
      left_out    = case when v_apply ? 'left_out' then sync.uuid_set(v_apply -> 'left_out') else w.left_out end,
      field_edited_at = w.field_edited_at || sync.stamp(v_apply, v_at),
      field_source    = w.field_source || sync.stamp(v_apply, v_src)
    where w.owner_id = v_id;
  end if;
  return v_id;
end;
$$;

revoke execute on function sync.apply_week_plan_change(jsonb) from public, anon, service_role;
grant execute on function sync.apply_week_plan_change(jsonb) to authenticated;

-- --- The one write entry point, now with week plans (from 20261219090000_day_plan.sql) ------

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
    'week_plan', coalesce((select jsonb_agg(to_jsonb(w)) from public.week_plans w where w.id = any (v_week_ids)), '[]')
  );
end;
$$;
