-- S-04 implementation review fixes (context/changes/ai-auto-sort/reviews/impl-review.md).
-- Not destructive: one column, new functions, replaced function bodies, tighter grants, and a
-- one-off repair of AI-written "no" marks (F1), itself logged as AI changes that can be undone.
--
-- * F1: the AI no longer writes important/urgent = false (ai-sort). A stored false is an explicit
--   mark that beats the due-date rule, so it is reset to null (by due date) here.
-- * F2: an open suggestion closes (superseded) once its field no longer shows the value it was
--   made against, whoever changed it; accepting one (field set to its value) leaves it for the
--   device's "accepted".
-- * F3: an owner change beats a value the AI set, whatever the stamps (except the capture itself).
-- * F4: claims last 3 minutes (longer than a 150 s run); a run releases what it did not start.
-- * F5: tasks that used their 5 attempts are retried once a day; the sweep reports them.
-- * F7: the server-only sort columns on tasks are no longer writable by the owner.
-- * F9: learning counts a correction only when the owner changed the field away from the AI's
--   value within 7 days of it.
-- * F10: the tags Jev is asked about are capped, most used first.

-- --- F1: repair AI-written "no" marks -------------------------------------------------------

with fixed as (
  select t.id, t.owner_id, f.field, to_jsonb(t) -> f.field as before
  from public.tasks t
  cross join (values ('important'), ('urgent')) as f (field)
  where t.field_source ->> f.field = 'ai' and to_jsonb(t) -> f.field = 'false'::jsonb
)
insert into public.ai_changes (owner_id, row_id, field, before, after, confidence, model, kind, batch_id)
select owner_id, id, field, before, 'null'::jsonb, null, 'review-fix-f1', 'applied', null from fixed;

update public.tasks t set
  important = case when t.field_source ->> 'important' = 'ai' and t.important = false then null else t.important end,
  urgent = case when t.field_source ->> 'urgent' = 'ai' and t.urgent = false then null else t.urgent end,
  field_edited_at = t.field_edited_at
    || case when t.field_source ->> 'important' = 'ai' and t.important = false then jsonb_build_object('important', now()) else '{}' end
    || case when t.field_source ->> 'urgent' = 'ai' and t.urgent = false then jsonb_build_object('urgent', now()) else '{}' end
where (t.field_source ->> 'important' = 'ai' and t.important = false)
   or (t.field_source ->> 'urgent' = 'ai' and t.urgent = false);

update public.ai_changes a set
  status = 'superseded',
  field_edited_at = a.field_edited_at || jsonb_build_object('status', now()),
  field_source = a.field_source || jsonb_build_object('status', 'ai')
where a.kind = 'suggested' and a.status = 'active' and a.field in ('important', 'urgent') and a.after = 'false'::jsonb;

-- --- F3: the owner beats the AI --------------------------------------------------------------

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
    'keywords', 'completed_at', 'deleted_at', 'captured_at'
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

  select t.field_edited_at, t.field_source, t.due_time, t.start_time
  into v_stamps, v_sources, v_due_time, v_start_time
  from public.tasks t
  where t.id = v_id
  for update;

  if not found then
    if not (v_fields ? 'title' and v_fields ? 'raw_input' and v_fields ? 'captured_at') then
      raise exception 'a new task needs title, raw_input and captured_at' using errcode = '22023';
    end if;
    insert into public.tasks (
      id, owner_id, title, raw_input, due_date, due_time, important, urgent,
      start_date, start_time, duration_minutes, list_id, tag_ids, parent_id, checklist, keywords,
      completed_at, deleted_at, captured_at, field_edited_at, field_source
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
      (select coalesce(jsonb_object_agg(k, to_jsonb(v_edited_at)), '{}') from jsonb_object_keys(v_fields) as k),
      (select coalesce(jsonb_object_agg(k, to_jsonb(v_source)), '{}') from jsonb_object_keys(v_fields) as k)
    );
    return v_id;
  end if;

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
      field_edited_at = t.field_edited_at
        || (select jsonb_object_agg(k, to_jsonb(v_edited_at)) from jsonb_object_keys(v_apply) as k),
      field_source = t.field_source
        || (select jsonb_object_agg(k, to_jsonb(v_source)) from jsonb_object_keys(v_apply) as k)
    where t.id = v_id;
  end if;
  return v_id;
end;
$$;

-- --- F2: suggestions close when their field moves on -----------------------------------------

create function sync.close_stale_suggestions()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_new jsonb := to_jsonb(new);
begin
  update public.ai_changes a set
    status = 'superseded',
    field_edited_at = a.field_edited_at || jsonb_build_object('status', now()),
    field_source = a.field_source || jsonb_build_object('status', 'ai')
  where a.row_id = new.id
    and a.kind = 'suggested'
    and a.status = 'active'
    and v_new -> a.field is distinct from a.before
    and v_new -> a.field is distinct from a.after;
  return null;
end;
$$;

revoke execute on function sync.close_stale_suggestions() from public, anon, authenticated, service_role;

create trigger tasks_close_stale_suggestions
  after update of title, list_id, tag_ids, important, urgent, keywords on public.tasks
  for each row execute function sync.close_stale_suggestions();

-- Close the ones already stale.
update public.ai_changes a set
  status = 'superseded',
  field_edited_at = a.field_edited_at || jsonb_build_object('status', now()),
  field_source = a.field_source || jsonb_build_object('status', 'ai')
from public.tasks t
where t.id = a.row_id and a.kind = 'suggested' and a.status = 'active'
  and to_jsonb(t) -> a.field is distinct from a.before
  and to_jsonb(t) -> a.field is distinct from a.after;

-- --- F4 + F5: claims, release, daily retry -----------------------------------------------------

alter table public.tasks add column ai_sort_claimed_at timestamptz;
comment on column public.tasks.ai_sort_claimed_at is 'When a sort run last claimed this task (server only); a task out of attempts is retried a day later.';
comment on column public.tasks.ai_sort_started_at is 'When a sort run claimed this task (server only); claims expire after 3 minutes.';
comment on column public.tasks.ai_sort_attempts is 'Sort runs that claimed this task (server only); after 5 the sweep retries it once a day.';

create or replace function public.claim_ai_sort(p_owner uuid, p_ids uuid[] default null, p_force boolean default false, p_limit integer default 20)
returns setof public.tasks
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
    update public.tasks t set
      ai_sort_started_at = now(),
      ai_sort_claimed_at = now(),
      ai_sort_attempts = t.ai_sort_attempts + 1
    where t.id in (
      select c.id from public.tasks c
      where c.owner_id = p_owner
        and c.deleted_at is null
        and (p_ids is null or c.id = any (p_ids))
        and (p_force or (c.ai_sorted_at is null and c.completed_at is null
                         and (c.ai_sort_attempts < 5 or c.ai_sort_claimed_at < now() - interval '1 day')))
        and (c.ai_sort_started_at is null or c.ai_sort_started_at < now() - interval '3 minutes')
      order by c.captured_at
      limit greatest(p_limit, 0)
      for update skip locked
    )
    returning t.*;
end;
$$;

-- Gives back claims a run took but never started (it ran out of time): no attempt used.
create function public.release_ai_sort(p_owner uuid, p_ids uuid[])
returns void
language sql
security definer
set search_path = ''
as $$
  update public.tasks t set
    ai_sort_started_at = null,
    ai_sort_attempts = greatest(t.ai_sort_attempts - 1, 0)
  where t.owner_id = p_owner and t.id = any (p_ids) and t.ai_sort_started_at is not null;
$$;

-- Unsorted open tasks that used their attempts (the sweep reports them as a failed run).
create function public.ai_sort_waiting(p_owner uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer from public.tasks t
  where t.owner_id = p_owner and t.ai_sorted_at is null and t.deleted_at is null
    and t.completed_at is null and t.ai_sort_attempts >= 5;
$$;

revoke execute on function public.release_ai_sort(uuid, uuid[]) from public, anon, authenticated;
revoke execute on function public.ai_sort_waiting(uuid) from public, anon, authenticated;
grant execute on function public.release_ai_sort(uuid, uuid[]) to service_role;
grant execute on function public.ai_sort_waiting(uuid) to service_role;

-- --- F7: server-only columns ----------------------------------------------------------------

revoke update on public.tasks from authenticated;
grant update (
  title, raw_input, due_date, due_time, completed_at, deleted_at, captured_at, field_edited_at,
  field_source, important, urgent, start_date, start_time, duration_minutes, list_id, tag_ids,
  parent_id, checklist, keywords, updated_at
) on public.tasks to authenticated;

-- --- F9: what counts as a correction ----------------------------------------------------------

create or replace function public.adjust_ai_thresholds(p_owner uuid)
returns setof public.ai_threshold_changes
language plpgsql
security definer
set search_path = ''
as $$
declare
  groups constant text[][] := array[['list', 'list_id'], ['tags', 'tag_ids'], ['important', 'important'], ['urgent', 'urgent']];
  v_group text;
  v_field text;
  v_since timestamptz;
  v_auto numeric;
  v_next numeric;
  v_corrected int;
  v_decided int;
  v_accepted int;
  v_reason text;
  i int;
begin
  for i in 1 .. array_length(groups, 1) loop
    v_group := groups[i][1];
    v_field := groups[i][2];

    insert into public.ai_thresholds (owner_id, field_group) values (p_owner, v_group)
    on conflict (owner_id, field_group) do nothing;

    select t.auto_at, t.adjusted_at into v_auto, v_since
    from public.ai_thresholds t
    where t.owner_id = p_owner and t.field_group = v_group
    for update;

    -- The last 20 auto-applied changes since the last move; corrected = undone, or the owner
    -- changed the field away from the AI's value within 7 days of it (review F9: a much later
    -- move, or tags added on top, is not a correction).
    select count(*) filter (
             where a.status = 'undone'
                or (coalesce(t.field_source ->> v_field, '') = 'owner'
                    and (t.field_edited_at ->> v_field)::timestamptz > a.created_at
                    and (t.field_edited_at ->> v_field)::timestamptz <= a.created_at + interval '7 days'
                    and to_jsonb(t) -> v_field is distinct from a.after
                    and not (v_field = 'tag_ids' and to_jsonb(t) -> v_field @> a.after)))
    into v_corrected
    from (
      select * from public.ai_changes a
      where a.owner_id = p_owner and a.field = v_field and a.kind = 'applied'
        and (v_since is null or a.created_at > v_since)
      order by a.created_at desc
      limit 20
    ) a
    left join public.tasks t on t.id = a.row_id;

    -- The last 20 suggestions the owner decided since the last move.
    select count(*), count(*) filter (where a.status = 'accepted')
    into v_decided, v_accepted
    from (
      select a.status from public.ai_changes a
      where a.owner_id = p_owner and a.field = v_field and a.kind = 'suggested'
        and a.status in ('accepted', 'dismissed')
        and (v_since is null or a.updated_at > v_since)
      order by a.updated_at desc
      limit 20
    ) a;

    v_next := v_auto;
    v_reason := null;
    if v_corrected >= 3 then
      v_next := least(0.98, v_auto + 0.03);
      v_reason := format('You corrected %s of the AI''s recent changes', v_corrected);
    elsif v_decided >= 20 and v_accepted >= 19 then
      v_next := greatest(0.80, v_auto - 0.03);
      v_reason := format('You accepted %s of the last %s suggestions', v_accepted, v_decided);
    end if;

    if v_reason is not null and v_next <> v_auto then
      update public.ai_thresholds t set auto_at = v_next, adjusted_at = now()
      where t.owner_id = p_owner and t.field_group = v_group;
      return query
        insert into public.ai_threshold_changes (owner_id, field_group, auto_before, auto_after, reason)
        values (p_owner, v_group, v_auto, v_next, v_reason)
        returning *;
    elsif v_reason is not null then
      -- At a bound: nothing to move, but start counting again.
      update public.ai_thresholds t set adjusted_at = now()
      where t.owner_id = p_owner and t.field_group = v_group;
    end if;
  end loop;
end;
$$;

-- --- F10: the tags Jev is asked about -----------------------------------------------------------

create function public.ai_sort_tags(p_owner uuid, p_limit integer default 50)
returns table (id uuid, name text)
language sql
stable
security definer
set search_path = ''
as $$
  select g.id, g.name
  from public.tags g
  left join lateral (
    select count(*) as uses from public.tasks t
    where t.owner_id = p_owner and t.deleted_at is null and g.id = any (t.tag_ids)
  ) u on true
  where g.owner_id = p_owner and g.deleted_at is null
  order by u.uses desc, g.name
  limit greatest(p_limit, 0);
$$;

revoke execute on function public.ai_sort_tags(uuid, integer) from public, anon, authenticated;
grant execute on function public.ai_sort_tags(uuid, integer) to service_role;
