-- S-25 phase 1: projects and goals (FR-017).
--
-- * goals and projects sync like lists: ids from the device, per-field merge, soft delete. The
--   owner alone writes them; the AI never does.
-- * tasks.project_id links a task to a project, projects.goal_id a project to a goal. No foreign
--   keys: a row may arrive before the one it points to, and an unknown or deleted target reads
--   as none. A subtask belongs to its parent's project.
-- * projects.last_completed_at is kept here by triggers: the device drops completed tasks after
--   7 days, and "stalled" needs 14.

create table public.goals (
  id uuid primary key,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (length(btrim(name)) > 0),
  target_on date,
  completed_at timestamptz,
  deleted_at timestamptz,
  field_edited_at jsonb not null default '{}',
  field_source jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table public.goals is 'What the owner works towards (S-25); projects point at one.';

create index goals_owner_updated_at_idx on public.goals (owner_id, updated_at);

create trigger goals_set_updated_at before update on public.goals
  for each row execute function public.set_updated_at();

alter table public.goals enable row level security;

create policy "owner can read own goals" on public.goals for select to authenticated
  using (owner_id = (select auth.uid()));
create policy "owner can insert own goals" on public.goals for insert to authenticated
  with check (owner_id = (select auth.uid()));
create policy "owner can update own goals" on public.goals for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

revoke all on public.goals from anon, authenticated;
grant select on public.goals to authenticated;
grant insert (id, name, target_on, completed_at, deleted_at, field_edited_at, field_source) on public.goals to authenticated;
grant update (name, target_on, completed_at, deleted_at, field_edited_at, field_source) on public.goals to authenticated;

create table public.projects (
  id uuid primary key,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (length(btrim(name)) > 0),
  goal_id uuid,
  deadline_on date,
  started_at timestamptz not null,
  last_completed_at timestamptz,
  completed_at timestamptz,
  deleted_at timestamptz,
  field_edited_at jsonb not null default '{}',
  field_source jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table public.projects is 'Groups of tasks with an optional deadline and goal (S-25). Health is computed on the device.';
comment on column public.projects.goal_id is 'The project''s goal; null, unknown or deleted = none. No FK: see migration notes.';
comment on column public.projects.started_at is 'When the project was created or last reopened (device time): the stalled clock starts here.';
comment on column public.projects.last_completed_at is 'Newest completion among its live tasks and their subtasks. Kept by triggers, never by a client.';

create index projects_owner_updated_at_idx on public.projects (owner_id, updated_at);

create trigger projects_set_updated_at before update on public.projects
  for each row execute function public.set_updated_at();

alter table public.projects enable row level security;

create policy "owner can read own projects" on public.projects for select to authenticated
  using (owner_id = (select auth.uid()));
create policy "owner can insert own projects" on public.projects for insert to authenticated
  with check (owner_id = (select auth.uid()));
create policy "owner can update own projects" on public.projects for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

-- last_completed_at is left out: only the triggers write it.
revoke all on public.projects from anon, authenticated;
grant select on public.projects to authenticated;
grant insert (id, name, goal_id, deadline_on, started_at, completed_at, deleted_at, field_edited_at, field_source) on public.projects to authenticated;
grant update (name, goal_id, deadline_on, started_at, completed_at, deleted_at, field_edited_at, field_source) on public.projects to authenticated;

alter table public.tasks add column project_id uuid;
comment on column public.tasks.project_id is 'The task''s project (S-25), owner only; null, unknown or deleted = none. Ignored on a subtask of a live parent. No FK.';
create index tasks_project_idx on public.tasks (project_id) where project_id is not null;
-- For the triggers below: a task's subtasks.
create index tasks_parent_idx on public.tasks (parent_id) where parent_id is not null;
grant update (project_id) on public.tasks to authenticated;

-- --- Merges ------------------------------------------------------------------------------------

create function sync.apply_goal_change(change jsonb)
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
  perform sync.check_change(change, array['name', 'target_on', 'completed_at', 'deleted_at'], 'goal');
  if coalesce(change ->> 'source', 'owner') <> 'owner' then
    raise exception 'the AI may not change goals' using errcode = '22023';
  end if;

  select g.field_edited_at, g.field_source into v_stamps, v_sources
  from public.goals g where g.id = v_id for update;

  if not found then
    if not v_fields ? 'name' then
      raise exception 'a new goal needs a name' using errcode = '22023';
    end if;
    -- owner_id comes from its default, auth.uid().
    insert into public.goals (id, name, target_on, completed_at, deleted_at, field_edited_at, field_source)
    values (
      v_id,
      coalesce(nullif(sync.trim_name(v_fields ->> 'name'), ''), 'Untitled'),
      (v_fields ->> 'target_on')::date,
      (v_fields ->> 'completed_at')::timestamptz,
      (v_fields ->> 'deleted_at')::timestamptz,
      sync.stamp(v_fields, v_at), sync.stamp(v_fields, v_src)
    );
    return v_id;
  end if;

  v_apply := sync.winning_fields(change, v_stamps, v_sources);
  if v_apply <> '{}' then
    update public.goals g set
      name = case when v_apply ? 'name' then sync.trim_name(v_apply ->> 'name') else g.name end,
      target_on = case when v_apply ? 'target_on' then (v_apply ->> 'target_on')::date else g.target_on end,
      completed_at = case when v_apply ? 'completed_at' then (v_apply ->> 'completed_at')::timestamptz else g.completed_at end,
      deleted_at = case when v_apply ? 'deleted_at' then (v_apply ->> 'deleted_at')::timestamptz else g.deleted_at end,
      field_edited_at = g.field_edited_at || sync.stamp(v_apply, v_at),
      field_source = g.field_source || sync.stamp(v_apply, v_src)
    where g.id = v_id;
  end if;
  return v_id;
end;
$$;

revoke execute on function sync.apply_goal_change(jsonb) from public, anon, service_role;
grant execute on function sync.apply_goal_change(jsonb) to authenticated;

create function sync.apply_project_change(change jsonb)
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
  perform sync.check_change(change, array['name', 'goal_id', 'deadline_on', 'started_at', 'completed_at', 'deleted_at'], 'project');
  if coalesce(change ->> 'source', 'owner') <> 'owner' then
    raise exception 'the AI may not change projects' using errcode = '22023';
  end if;

  select p.field_edited_at, p.field_source into v_stamps, v_sources
  from public.projects p where p.id = v_id for update;

  if not found then
    if not v_fields ? 'name' then
      raise exception 'a new project needs a name' using errcode = '22023';
    end if;
    -- owner_id comes from its default, auth.uid().
    insert into public.projects (id, name, goal_id, deadline_on, started_at, completed_at, deleted_at, field_edited_at, field_source)
    values (
      v_id,
      coalesce(nullif(sync.trim_name(v_fields ->> 'name'), ''), 'Untitled'),
      sync.uuid_or_null(v_fields ->> 'goal_id'),
      (v_fields ->> 'deadline_on')::date,
      coalesce((v_fields ->> 'started_at')::timestamptz, (change ->> 'edited_at')::timestamptz),
      (v_fields ->> 'completed_at')::timestamptz,
      (v_fields ->> 'deleted_at')::timestamptz,
      sync.stamp(v_fields, v_at), sync.stamp(v_fields, v_src)
    );
    return v_id;
  end if;

  v_apply := sync.winning_fields(change, v_stamps, v_sources);
  if v_apply <> '{}' then
    update public.projects p set
      name = case when v_apply ? 'name' then sync.trim_name(v_apply ->> 'name') else p.name end,
      goal_id = case when v_apply ? 'goal_id' then sync.uuid_or_null(v_apply ->> 'goal_id') else p.goal_id end,
      deadline_on = case when v_apply ? 'deadline_on' then (v_apply ->> 'deadline_on')::date else p.deadline_on end,
      started_at = case when v_apply ? 'started_at' then coalesce((v_apply ->> 'started_at')::timestamptz, p.started_at) else p.started_at end,
      completed_at = case when v_apply ? 'completed_at' then (v_apply ->> 'completed_at')::timestamptz else p.completed_at end,
      deleted_at = case when v_apply ? 'deleted_at' then (v_apply ->> 'deleted_at')::timestamptz else p.deleted_at end,
      field_edited_at = p.field_edited_at || sync.stamp(v_apply, v_at),
      field_source = p.field_source || sync.stamp(v_apply, v_src)
    where p.id = v_id;
  end if;
  return v_id;
end;
$$;

revoke execute on function sync.apply_project_change(jsonb) from public, anon, service_role;
grant execute on function sync.apply_project_change(jsonb) to authenticated;

-- --- Last completion ---------------------------------------------------------------------------

-- Recomputes last_completed_at of these projects, the given owner's only. Locks each project row
-- before reading its tasks, so two devices completing tasks at once can't leave the older value;
-- in id order, so they can't deadlock.
create function sync.refresh_projects(p_owner uuid, p_projects uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_last timestamptz;
begin
  for v_id in
    select p.id from public.projects p
    where p.id = any (p_projects) and p.owner_id = p_owner
    order by p.id
    for update
  loop
    select max(c.completed_at) into v_last from (
      -- Its own tasks; a subtask of a live parent follows the parent instead.
      select t.completed_at from public.tasks t
      where t.project_id = v_id and t.owner_id = p_owner and t.deleted_at is null
        and not exists (
          select 1 from public.tasks x
          where x.id = t.parent_id and x.id <> t.id and x.owner_id = p_owner and x.deleted_at is null
        )
      union all
      select s.completed_at from public.tasks t
      join public.tasks s on s.parent_id = t.id and s.id <> t.id and s.owner_id = p_owner and s.deleted_at is null
      where t.project_id = v_id and t.owner_id = p_owner and t.deleted_at is null
    ) c;
    update public.projects p set last_completed_at = v_last
    where p.id = v_id and p.last_completed_at is distinct from v_last;
  end loop;
end;
$$;

create function sync.task_project_progress()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_parents uuid[] := array[new.parent_id];
  v_projects uuid[] := array[new.project_id];
begin
  if tg_op = 'UPDATE' then
    v_parents := v_parents || old.parent_id;
    v_projects := v_projects || old.project_id;
  end if;
  -- The parents' projects, and the subtasks' own ones (they count when this task is deleted).
  select v_projects || coalesce(array_agg(distinct t.project_id), '{}') into v_projects
  from public.tasks t
  where t.project_id is not null and t.owner_id = new.owner_id
    and (t.id = any (v_parents) or t.parent_id = new.id);
  v_projects := array_remove(v_projects, null);
  if cardinality(v_projects) > 0 then
    perform sync.refresh_projects(new.owner_id, v_projects);
  end if;
  return null;
end;
$$;

-- A task may arrive before its project (no foreign key), already completed.
create function sync.new_project_progress()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform sync.refresh_projects(new.owner_id, array[new.id]);
  return null;
end;
$$;

revoke execute on function sync.refresh_projects(uuid, uuid[]) from public, anon, authenticated, service_role;
revoke execute on function sync.task_project_progress() from public, anon, authenticated, service_role;
revoke execute on function sync.new_project_progress() from public, anon, authenticated, service_role;

create trigger tasks_project_progress_insert after insert on public.tasks
  for each row execute function sync.task_project_progress();
create trigger tasks_project_progress_update after update of completed_at, deleted_at, project_id, parent_id on public.tasks
  for each row
  when (old.completed_at is distinct from new.completed_at or old.deleted_at is distinct from new.deleted_at
        or old.project_id is distinct from new.project_id or old.parent_id is distinct from new.parent_id)
  execute function sync.task_project_progress();
create trigger projects_progress_insert after insert on public.projects
  for each row execute function sync.new_project_progress();

-- --- Tasks: project_id joins the merge ---------------------------------------------------------

-- Redefined from 20261229100000_meeting_notes.sql: adds project_id.
create or replace function sync.apply_task_change(change jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  allowed constant text[] := array[
    'title', 'raw_input', 'due_date', 'due_time', 'important', 'urgent',
    'start_date', 'start_time', 'duration_minutes', 'list_id', 'tag_ids', 'parent_id', 'checklist',
    'keywords', 'completed_at', 'deleted_at', 'captured_at', 'board_status', 'reminders',
    'repeat_rule', 'repeat_from', 'repeat_of',
    'waiting_for', 'follow_up_on', 'follow_up_count', 'followed_up_on',
    'meeting_note_id', 'source_quote', 'project_id'
  ];
  v_id uuid := (change ->> 'row_id')::uuid;
  v_edited_at timestamptz := (change ->> 'edited_at')::timestamptz;
  v_source text := coalesce(change ->> 'source', 'owner');
  v_fields jsonb := change -> 'fields';
  v_stamps jsonb;
  v_sources jsonb;
  v_due_time time;
  v_start_time time;
  v_apply jsonb := '{}';
  v_key text;
  v_inserted integer := 0;
  v_waiting text;
begin
  if v_id is null or v_edited_at is null or v_fields is null or jsonb_typeof(v_fields) <> 'object' then
    raise exception 'each change needs row_id, edited_at and a fields object' using errcode = '22023';
  end if;
  if v_source not in ('owner', 'ai') then
    raise exception 'unknown change source: %', v_source using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_fields) loop
    if not v_key = any (allowed) then
      raise exception 'unknown task field: %', v_key using errcode = '22023';
    end if;
  end loop;
  -- S-08: the board status is the owner's alone; the AI never sets it.
  if v_fields ? 'board_status' then
    if v_source = 'ai' then
      raise exception 'the AI may not set board_status' using errcode = '22023';
    end if;
    if coalesce(v_fields ->> 'board_status', '') not in ('todo', 'doing') then
      raise exception 'board_status must be todo or doing' using errcode = '22023';
    end if;
  end if;

  -- S-10: reminders are the owner's alone; the AI never sets them. Odd shapes are cleaned
  -- (sync.reminders), never refused.
  if v_fields ? 'reminders' and v_source = 'ai' then
    raise exception 'the AI may not set reminders' using errcode = '22023';
  end if;

  -- S-10: repeats are the owner's alone.
  if v_source = 'ai' and (v_fields ? 'repeat_rule' or v_fields ? 'repeat_from' or v_fields ? 'repeat_of') then
    raise exception 'the AI may not set repeats' using errcode = '22023';
  end if;
  if v_fields ? 'repeat_from' and coalesce(v_fields ->> 'repeat_from', '') not in ('due', 'completion') then
    raise exception 'repeat_from must be due or completion' using errcode = '22023';
  end if;
  if v_fields ->> 'repeat_rule' is not null
     and not (v_fields ->> 'repeat_rule' like 'DTSTART:%' and v_fields ->> 'repeat_rule' like '%RRULE:FREQ=%') then
    raise exception 'repeat_rule is not a repeat rule' using errcode = '22023';
  end if;

  -- S-11: waiting-for is the owner's alone.
  if v_source = 'ai' and (v_fields ? 'waiting_for' or v_fields ? 'follow_up_on'
                          or v_fields ? 'follow_up_count' or v_fields ? 'followed_up_on') then
    raise exception 'the AI may not set waiting-for' using errcode = '22023';
  end if;

  -- S-25: the project is the owner's alone.
  if v_source = 'ai' and v_fields ? 'project_id' then
    raise exception 'the AI may not set project_id' using errcode = '22023';
  end if;

  select t.field_edited_at, t.field_source, t.due_time, t.start_time
  into v_stamps, v_sources, v_due_time, v_start_time
  from public.tasks t
  where t.id = v_id
  for update;

  if not found then
    -- The AI's half of a repeat copy (its list, tags, priority) for a copy skipped as a
    -- duplicate: nothing to apply it to, and nothing for the owner to fix.
    -- Only the fields a copy's AI half carries (review F5): any other AI change for a missing
    -- row is still refused.
    if v_source = 'ai' and not (v_fields ? 'title' and v_fields ? 'raw_input' and v_fields ? 'captured_at')
       and not exists (
         select 1 from jsonb_object_keys(v_fields) k
         where k not in ('list_id', 'tag_ids', 'keywords', 'important', 'urgent', 'duration_minutes')
       ) then
      return v_id;
    end if;
    if not (v_fields ? 'title' and v_fields ? 'raw_input' and v_fields ? 'captured_at') then
      raise exception 'a new task needs title, raw_input and captured_at' using errcode = '22023';
    end if;
    v_waiting := sync.waiting_name(v_fields -> 'waiting_for');
    insert into public.tasks (
      id, owner_id, title, raw_input, due_date, due_time, important, urgent,
      start_date, start_time, duration_minutes, list_id, tag_ids, parent_id, checklist, keywords,
      completed_at, deleted_at, captured_at, board_status, reminders,
      repeat_rule, repeat_from, repeat_of,
      waiting_for, follow_up_on, follow_up_count, followed_up_on,
      meeting_note_id, source_quote, project_id,
      ai_sorted_at, field_edited_at, field_source
    ) values (
      v_id,
      auth.uid(),
      v_fields ->> 'title',
      v_fields ->> 'raw_input',
      (v_fields ->> 'due_date')::date,
      case when v_fields ->> 'due_date' is null then null else (v_fields ->> 'due_time')::time end,
      (v_fields ->> 'important')::boolean,
      (v_fields ->> 'urgent')::boolean,
      (v_fields ->> 'start_date')::date,
      case when v_fields ->> 'start_date' is null then null else (v_fields ->> 'start_time')::time end,
      sync.duration(v_fields -> 'duration_minutes'),
      sync.uuid_or_null(v_fields ->> 'list_id'),
      sync.uuid_set(v_fields -> 'tag_ids'),
      nullif(sync.uuid_or_null(v_fields ->> 'parent_id'), v_id),
      sync.checklist(v_fields -> 'checklist'),
      sync.text_set(v_fields -> 'keywords'),
      (v_fields ->> 'completed_at')::timestamptz,
      (v_fields ->> 'deleted_at')::timestamptz,
      (v_fields ->> 'captured_at')::timestamptz,
      coalesce(v_fields ->> 'board_status', 'todo'),
      case when v_fields ->> 'due_date' is null then '[]'::jsonb else sync.reminders(v_fields -> 'reminders') end,
      case when v_fields ->> 'due_date' is null then null else v_fields ->> 'repeat_rule' end,
      coalesce(v_fields ->> 'repeat_from', 'due'),
      nullif(sync.uuid_or_null(v_fields ->> 'repeat_of'), v_id),
      v_waiting,
      -- S-11: a waiting task always has a follow-up; not waiting, none.
      case when v_waiting is null then null
           else coalesce((v_fields ->> 'follow_up_on')::date, sync.default_follow_up((v_fields ->> 'due_date')::date)) end,
      coalesce(sync.follow_up_count(v_fields -> 'follow_up_count'), 0),
      (v_fields ->> 'followed_up_on')::date,
      -- S-12: the meeting a task came from (only one of the owner's own) and the quote.
      sync.own_meeting_note(v_fields -> 'meeting_note_id'),
      sync.source_quote(v_fields -> 'source_quote'),
      sync.uuid_or_null(v_fields ->> 'project_id'),
      -- A copy carries the sorting of the task it repeats: the AI does not sort it again.
      case when sync.uuid_or_null(v_fields ->> 'repeat_of') is null then null else now() end,
      (select coalesce(jsonb_object_agg(k, to_jsonb(v_edited_at)), '{}') from jsonb_object_keys(v_fields) as k),
      (select coalesce(jsonb_object_agg(k, to_jsonb(v_source)), '{}') from jsonb_object_keys(v_fields) as k)
    )
    -- A second live copy of the same task (another device completed it too): skipped quietly.
    on conflict (repeat_of) where repeat_of is not null and deleted_at is null do nothing;
    get diagnostics v_inserted = row_count;
    -- A new top-level copy: carry over the original's live subtasks the device no longer held
    -- (it keeps completed rows for 7 days only). The device sends its own subtask copies first,
    -- so only the missing ones are added here (review F3).
    if v_inserted = 1 and v_fields ->> 'repeat_of' is not null and v_fields ->> 'parent_id' is null then
      perform sync.copy_missing_subtasks(v_id, (v_fields ->> 'repeat_of')::uuid, (v_fields ->> 'due_date')::date, v_edited_at);
    end if;
    return v_id;
  end if;

  -- repeat_of is set when a copy is created, never changed later.
  v_fields := v_fields - 'repeat_of';

  for v_key in select jsonb_object_keys(v_fields) loop
    -- Later edit wins; equal stamp is a replay (no-op); the AI never overwrites the owner,
    -- except a title still exactly as captured (the AI may correct it once; see header).
    -- The owner always beats a value the AI set, whatever the stamps (review F3): an edit made
    -- offline before the AI ran still wins when it arrives. Not the capture itself (stamped at
    -- captured_at): a re-sent capture must not undo the AI's fix of the captured title.
    if (v_stamps ->> v_key is null or v_edited_at > (v_stamps ->> v_key)::timestamptz
        or (v_source = 'owner' and coalesce(v_sources ->> v_key, '') = 'ai'
            and v_edited_at > coalesce((v_stamps ->> 'captured_at')::timestamptz, '-infinity')))
       and not (v_source = 'ai' and coalesce(v_sources ->> v_key, '') = 'owner'
                and not (v_key = 'title'
                         and (v_stamps ->> 'title')::timestamptz is not distinct from (v_stamps ->> 'captured_at')::timestamptz)) then
      v_apply := v_apply || jsonb_build_object(v_key, v_fields -> v_key);
    end if;
  end loop;

  -- F5: the AI never empties a date whose time the owner set.
  if v_source = 'ai' then
    if v_apply ? 'due_date' and v_apply ->> 'due_date' is null
       and v_due_time is not null and coalesce(v_sources ->> 'due_time', '') = 'owner' then
      v_apply := v_apply - 'due_date';
    end if;
    if v_apply ? 'start_date' and v_apply ->> 'start_date' is null
       and v_start_time is not null and coalesce(v_sources ->> 'start_time', '') = 'owner' then
      v_apply := v_apply - 'start_date';
    end if;
  end if;

  if v_apply <> '{}' then
    update public.tasks t set
      title        = case when v_apply ? 'title' then v_apply ->> 'title' else t.title end,
      raw_input    = case when v_apply ? 'raw_input' then v_apply ->> 'raw_input' else t.raw_input end,
      due_date     = case when v_apply ? 'due_date' then (v_apply ->> 'due_date')::date else t.due_date end,
      -- A time only exists with a date: when the merged date is empty, so is the time.
      due_time     = case
                       when (case when v_apply ? 'due_date' then (v_apply ->> 'due_date')::date else t.due_date end) is null then null
                       when v_apply ? 'due_time' then (v_apply ->> 'due_time')::time
                       else t.due_time
                     end,
      important    = case when v_apply ? 'important' then (v_apply ->> 'important')::boolean else t.important end,
      urgent       = case when v_apply ? 'urgent' then (v_apply ->> 'urgent')::boolean else t.urgent end,
      start_date   = case when v_apply ? 'start_date' then (v_apply ->> 'start_date')::date else t.start_date end,
      start_time   = case
                       when (case when v_apply ? 'start_date' then (v_apply ->> 'start_date')::date else t.start_date end) is null then null
                       when v_apply ? 'start_time' then (v_apply ->> 'start_time')::time
                       else t.start_time
                     end,
      duration_minutes = case when v_apply ? 'duration_minutes' then sync.duration(v_apply -> 'duration_minutes') else t.duration_minutes end,
      list_id      = case when v_apply ? 'list_id' then sync.uuid_or_null(v_apply ->> 'list_id') else t.list_id end,
      tag_ids      = case when v_apply ? 'tag_ids' then sync.uuid_set(v_apply -> 'tag_ids') else t.tag_ids end,
      parent_id    = case when v_apply ? 'parent_id' then nullif(sync.uuid_or_null(v_apply ->> 'parent_id'), v_id) else t.parent_id end,
      checklist    = case when v_apply ? 'checklist' then sync.checklist(v_apply -> 'checklist') else t.checklist end,
      keywords     = case when v_apply ? 'keywords' then sync.text_set(v_apply -> 'keywords') else t.keywords end,
      completed_at = case when v_apply ? 'completed_at' then (v_apply ->> 'completed_at')::timestamptz else t.completed_at end,
      deleted_at   = case when v_apply ? 'deleted_at' then (v_apply ->> 'deleted_at')::timestamptz else t.deleted_at end,
      captured_at  = case when v_apply ? 'captured_at' then (v_apply ->> 'captured_at')::timestamptz else t.captured_at end,
      board_status = case when v_apply ? 'board_status' then v_apply ->> 'board_status' else t.board_status end,
      -- Reminders are relative to the due date: without a date there are none.
      reminders    = case
                       when (case when v_apply ? 'due_date' then (v_apply ->> 'due_date')::date else t.due_date end) is null then '[]'::jsonb
                       when v_apply ? 'reminders' then sync.reminders(v_apply -> 'reminders')
                       else t.reminders
                     end,
      -- A repeat steps from the due date: without a date the task does not repeat.
      repeat_rule  = case
                       when (case when v_apply ? 'due_date' then (v_apply ->> 'due_date')::date else t.due_date end) is null then null
                       when v_apply ? 'repeat_rule' then v_apply ->> 'repeat_rule'
                       else t.repeat_rule
                     end,
      repeat_from  = case when v_apply ? 'repeat_from' then v_apply ->> 'repeat_from' else t.repeat_from end,
      waiting_for  = case when v_apply ? 'waiting_for' then sync.waiting_name(v_apply -> 'waiting_for') else t.waiting_for end,
      -- S-11: a waiting task always has a follow-up (the default when none is given); when
      -- waiting ends, none. The count and last follow-up stay as history.
      follow_up_on = case
                       when (case when v_apply ? 'waiting_for' then sync.waiting_name(v_apply -> 'waiting_for') else t.waiting_for end) is null then null
                       else coalesce(
                         case when v_apply ? 'follow_up_on' then (v_apply ->> 'follow_up_on')::date else t.follow_up_on end,
                         sync.default_follow_up(case when v_apply ? 'due_date' then (v_apply ->> 'due_date')::date else t.due_date end))
                     end,
      follow_up_count = case when v_apply ? 'follow_up_count'
                             then coalesce(sync.follow_up_count(v_apply -> 'follow_up_count'), t.follow_up_count)
                             else t.follow_up_count end,
      followed_up_on = case when v_apply ? 'followed_up_on' then (v_apply ->> 'followed_up_on')::date else t.followed_up_on end,
      meeting_note_id = case when v_apply ? 'meeting_note_id' then sync.own_meeting_note(v_apply -> 'meeting_note_id') else t.meeting_note_id end,
      source_quote = case when v_apply ? 'source_quote' then sync.source_quote(v_apply -> 'source_quote') else t.source_quote end,
      project_id   = case when v_apply ? 'project_id' then sync.uuid_or_null(v_apply ->> 'project_id') else t.project_id end,
      field_edited_at = t.field_edited_at
        || (select jsonb_object_agg(k, to_jsonb(v_edited_at)) from jsonb_object_keys(v_apply) as k),
      field_source = t.field_source
        || (select jsonb_object_agg(k, to_jsonb(v_source)) from jsonb_object_keys(v_apply) as k)
    where t.id = v_id;
  end if;
  return v_id;
end;
$$;

-- --- The one write entry point, now with goals and projects --------------------------------------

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
  v_share_ids uuid[] := '{}';
  v_goal_ids uuid[] := '{}';
  v_project_ids uuid[] := '{}';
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
      when 'ready_by_share' then v_share_ids := v_share_ids || sync.apply_ready_by_share_change(change);
      when 'goal' then v_goal_ids := v_goal_ids || sync.apply_goal_change(change);
      when 'project' then v_project_ids := v_project_ids || sync.apply_project_change(change);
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
    'time_entry', coalesce((select jsonb_agg(to_jsonb(e)) from public.time_entries e where e.id = any (v_entry_ids)), '[]'),
    'ready_by_share', coalesce((select jsonb_agg(to_jsonb(r)) from public.ready_by_shares r where r.id = any (v_share_ids)), '[]'),
    'goal', coalesce((select jsonb_agg(to_jsonb(g)) from public.goals g where g.id = any (v_goal_ids)), '[]'),
    -- A project whose last completion moved because of a task comes back with the next fetch.
    'project', coalesce((select jsonb_agg(to_jsonb(p)) from public.projects p where p.id = any (v_project_ids)), '[]')
  );
end;
$$;
