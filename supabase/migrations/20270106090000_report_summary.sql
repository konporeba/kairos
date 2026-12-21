-- S-26 phase 2: the numbers behind Reports (FR-032) that need tasks the device no longer holds
-- (it keeps completed tasks for 7 days). One read-only call, bound by RLS to the caller, returns a
-- few KB: per period, the tasks completed, the postponements, the shared dates due and kept, and
-- the same per list and project. Planned vs done and estimate accuracy are worked out on the
-- device from rows it already keeps.
--
-- "Done" is the same everywhere (and in src/lib/reports.ts): a top-level task (no parent, or a
-- deleted one) with completed_at set, counted on the local day of completed_at in the owner's
-- zone. Each repeat copy is its own task; a reopened one is not done; one deleted after it was
-- done still counts.

-- The caller's time zone, for queries that run with the caller's rights (sync.owner_time_zone
-- itself is not theirs to run).
create function sync.caller_time_zone()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select sync.owner_time_zone(auth.uid());
$$;

revoke execute on function sync.caller_time_zone() from public, anon, service_role;
grant execute on function sync.caller_time_zone() to authenticated;

-- For the completions per period (the device already holds open tasks; this skips them).
create index tasks_owner_completed_idx on public.tasks (owner_id, completed_at) where completed_at is not null;

create function public.report_summary(p_range text)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_tz text := sync.caller_time_zone();
  v_today date := sync.caller_today();
  v_count integer;
  v_first date;
  v_last date;
  v_since timestamptz;
  v_result jsonb;
begin
  if p_range is null or p_range not in ('week', 'month') then
    raise exception 'range must be week or month' using errcode = '22023';
  end if;
  v_count := case p_range when 'week' then 8 else 6 end;
  if p_range = 'week' then
    v_first := date_trunc('week', v_today::timestamp)::date - 7 * (v_count - 1);
    v_last := date_trunc('week', v_today::timestamp)::date + 6;
  else
    v_first := (date_trunc('month', v_today::timestamp) - make_interval(months => v_count - 1))::date;
    v_last := (date_trunc('month', v_today::timestamp) + interval '1 month' - interval '1 day')::date;
  end if;
  -- A day early, so no completion near midnight is missed; the local day decides.
  v_since := (v_first - 1)::timestamp at time zone 'UTC';

  with periods as (
    select s.start_on,
           case when p_range = 'week' then s.start_on + 6
                else (s.start_on + interval '1 month' - interval '1 day')::date end as end_on
    from generate_series(0, v_count - 1) as i
    cross join lateral (
      select case when p_range = 'week' then v_first + 7 * i
                  else (v_first + make_interval(months => i))::date end as start_on
    ) s
  ),
  -- Tasks with the project they count under: a subtask of a live parent follows the parent.
  info as (
    select t.id, t.title, t.list_id, t.completed_at, t.deleted_at,
           par.id is not null as has_live_parent,
           case when par.id is null then t.project_id else par.project_id end as project_id
    from public.tasks t
    left join public.tasks par on par.id = t.parent_id and par.id <> t.id and par.deleted_at is null
  ),
  done as (
    select i.id, i.list_id, i.project_id, (i.completed_at at time zone v_tz)::date as on_day
    from info i
    where i.completed_at is not null and i.completed_at >= v_since and not i.has_live_parent
      and (i.completed_at at time zone v_tz)::date between v_first and v_today
  ),
  post as (
    select p.task_id, p.kind, (p.to_date - p.from_date) as days, (p.created_at at time zone v_tz)::date as on_day,
           i.title, i.list_id, i.project_id
    from public.postponements p
    join info i on i.id = p.task_id
    where p.created_at >= v_since
      and (p.created_at at time zone v_tz)::date between v_first and v_today
  ),
  -- Each task's promise: its newest share that was not withdrawn (as activePromise on the device).
  promise as (
    select distinct on (r.task_id) r.task_id, r.late_on
    from public.ready_by_shares r
    where r.withdrawn_at is null
    order by r.task_id, r.shared_at desc, r.id desc
  ),
  -- Counted once the day has come or the task is done; kept when done by that day. A task
  -- deleted without being done is no longer a promise.
  prom as (
    select pr.late_on,
           i.completed_at is not null and (i.completed_at at time zone v_tz)::date <= pr.late_on as kept
    from promise pr
    join info i on i.id = pr.task_id
    where pr.late_on between v_first and v_last
      and (pr.late_on <= v_today or i.completed_at is not null)
      and not (i.deleted_at is not null and i.completed_at is null)
  ),
  -- Completions and postponements of one period, for the list and project tables.
  activity as (
    select pe.start_on, 'done' as what, d.list_id, d.project_id
    from periods pe join done d on d.on_day between pe.start_on and pe.end_on
    union all
    select pe.start_on, 'post', q.list_id, q.project_id
    from periods pe join post q on q.on_day between pe.start_on and pe.end_on
  )
  select jsonb_build_object(
    'range', p_range,
    'today', v_today,
    'periods', coalesce(jsonb_agg(jsonb_build_object(
      'start', pe.start_on,
      'end', pe.end_on,
      'current', v_today between pe.start_on and pe.end_on,
      'completed', (select count(*) from done d where d.on_day between pe.start_on and pe.end_on),
      'postpones', (
        select jsonb_build_object(
          'count', count(*),
          'days', coalesce(sum(q.days), 0),
          'owner', count(*) filter (where q.kind = 'owner'),
          'auto', count(*) filter (where q.kind = 'auto'),
          'top', (
            select coalesce(jsonb_agg(jsonb_build_object('taskId', y.task_id, 'title', y.title, 'count', y.n, 'days', y.days)
                                      order by y.n desc, y.days desc, y.title, y.task_id), '[]')
            from (
              select q2.task_id, q2.title, count(*) as n, sum(q2.days) as days
              from post q2
              where q2.on_day between pe.start_on and pe.end_on
              group by q2.task_id, q2.title
              order by n desc, days desc, q2.title, q2.task_id
              limit 3
            ) y
          )
        )
        from post q where q.on_day between pe.start_on and pe.end_on
      ),
      'promises', (
        select jsonb_build_object('due', count(*), 'kept', count(*) filter (where m.kept))
        from prom m where m.late_on between pe.start_on and pe.end_on
      ),
      -- No list, or one that never existed: the Inbox. A deleted list keeps its name.
      'lists', (
        select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'completed', x.completed, 'postponed', x.postponed)
                                  order by x.completed desc, x.postponed desc, x.name, x.id nulls last), '[]')
        from (
          select l.id, coalesce(l.name, 'Inbox') as name,
                 count(*) filter (where a.what = 'done') as completed,
                 count(*) filter (where a.what = 'post') as postponed
          from activity a
          left join public.lists l on l.id = a.list_id
          where a.start_on = pe.start_on
          group by l.id, l.name
        ) x
      ),
      -- Tasks without a project (or with one that never existed) are left out.
      'projects', (
        select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'completed', x.completed, 'postponed', x.postponed)
                                  order by x.completed desc, x.postponed desc, x.name, x.id), '[]')
        from (
          select pj.id, pj.name,
                 count(*) filter (where a.what = 'done') as completed,
                 count(*) filter (where a.what = 'post') as postponed
          from activity a
          join public.projects pj on pj.id = a.project_id
          where a.start_on = pe.start_on
          group by pj.id, pj.name
        ) x
      )
    ) order by pe.start_on), '[]')
  )
  into v_result
  from periods pe;

  return v_result;
end;
$$;

comment on function public.report_summary(text) is 'Reports (S-26): per-period completions, postponements, promises and list/project breakdowns for the caller. Read-only.';

revoke all on function public.report_summary(text) from public, anon;
grant execute on function public.report_summary(text) to authenticated;
