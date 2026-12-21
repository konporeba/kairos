-- S-26 review F2: report_summary read every task the owner has (one CTE, joined to parents,
-- materialised before any date filter), so tasks_owner_completed_idx went unused and the cost
-- grew with all history. Now completions are read through that index for the window only, and
-- postponements and promises read only their own tasks. Same results (report_summary.test.sql).
-- The owner filters repeat RLS so the planner can use the owner-first indexes.

create or replace function public.report_summary(p_range text)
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
  -- Completions in the window, read through tasks_owner_completed_idx. A subtask of a live
  -- parent is not done on its own.
  done as (
    select t.id, t.list_id, t.project_id, (t.completed_at at time zone v_tz)::date as on_day
    from public.tasks t
    where t.owner_id = (select auth.uid()) and t.completed_at >= v_since
      and (t.completed_at at time zone v_tz)::date between v_first and v_today
      and not exists (
        select 1 from public.tasks par
        where par.id = t.parent_id and par.id <> t.id and par.deleted_at is null
      )
  ),
  -- Postponements in the window, with the task's list and the project it counts under (a subtask
  -- of a live parent follows the parent's). Only their own tasks are read.
  post as (
    select p.task_id, p.kind, (p.to_date - p.from_date) as days, (p.created_at at time zone v_tz)::date as on_day,
           t.title, t.list_id, case when par.id is null then t.project_id else par.project_id end as project_id
    from public.postponements p
    join public.tasks t on t.id = p.task_id
    left join public.tasks par on par.id = t.parent_id and par.id <> t.id and par.deleted_at is null
    where p.owner_id = (select auth.uid()) and p.created_at >= v_since
      and (p.created_at at time zone v_tz)::date between v_first and v_today
  ),
  -- Each task's promise: its newest share that was not withdrawn (as activePromise on the device).
  promise as (
    select distinct on (r.task_id) r.task_id, r.late_on
    from public.ready_by_shares r
    where r.owner_id = (select auth.uid()) and r.withdrawn_at is null
    order by r.task_id, r.shared_at desc, r.id desc
  ),
  -- Counted once the day has come or the task is done; kept when done by that day. A task
  -- deleted without being done is no longer a promise.
  prom as (
    select pr.late_on,
           t.completed_at is not null and (t.completed_at at time zone v_tz)::date <= pr.late_on as kept
    from promise pr
    join public.tasks t on t.id = pr.task_id
    where pr.late_on between v_first and v_last
      and (pr.late_on <= v_today or t.completed_at is not null)
      and not (t.deleted_at is not null and t.completed_at is null)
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

