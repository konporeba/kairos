-- S-27 phase 4: every win of a week, for the review's "and N more". sync.week_review_figures
-- gains p_wins, how many wins to list (5 by default, as the job, the AI and weekly_review use;
-- null = all), and public.weekly_review_wins returns the caller's full list in the same order.
-- The body is 20270109100000_weekly_review_figures.sql's, with only the wins limit changed.

drop function sync.week_review_figures(uuid, date);

create function sync.week_review_figures(p_owner uuid, p_week_start date, p_wins integer default 5)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz text := sync.owner_time_zone(p_owner);
  v_today date := sync.owner_today(p_owner);
  v_end date := p_week_start + 6;
  -- The days looked at: the week, up to today ("so far").
  v_last date := least(p_week_start + 6, sync.owner_today(p_owner));
  -- A day early, so no completion or postponement near midnight is missed; the local day decides.
  v_since timestamptz := (p_week_start - 1)::timestamp at time zone 'UTC';
  v_first_closed date;
  v_planned jsonb;
  v_result jsonb;
begin
  -- Planned vs done (plannedVsDone): closed days from the first closed day on, today left out.
  select min(d.day) into v_first_closed from public.plan_days d where d.owner_id = p_owner;
  if v_first_closed is null then
    v_planned := jsonb_build_object('planned', 0, 'done', 0, 'hit', 0, 'missed', 0, 'rest', 0, 'freeze', 0, 'off', 0, 'unplanned', 0);
  else
    select jsonb_build_object(
      'planned', coalesce(sum(d.planned) filter (where d.approved and d.outcome in ('hit', 'miss')), 0),
      'done', coalesce(sum(d.done) filter (where d.approved and d.outcome in ('hit', 'miss')), 0),
      'hit', count(*) filter (where d.approved and d.outcome = 'hit'),
      'missed', count(*) filter (where d.approved and d.outcome = 'miss'),
      'rest', count(*) filter (where d.outcome = 'rest'),
      'freeze', count(*) filter (where d.outcome = 'freeze'),
      'off', count(*) filter (where d.outcome = 'off'),
      'unplanned', count(*) filter (where d.id is null or (not d.approved and d.outcome in ('hit', 'miss')))
    ) into v_planned
    from generate_series(greatest(p_week_start, v_first_closed), least(v_end, v_today - 1), interval '1 day') as g(day)
    left join public.plan_days d on d.owner_id = p_owner and d.day = g.day::date;
  end if;

  with
  -- Completions in the week (report_summary's "done"): a subtask of a live parent is not done
  -- on its own; a task deleted after it was done still counts.
  done as (
    select t.id, t.title, t.important, t.urgent, t.due_date, t.project_id, t.deleted_at, t.completed_at,
           (t.completed_at at time zone v_tz)::date as on_day
    from public.tasks t
    where t.owner_id = p_owner and t.completed_at >= v_since
      and (t.completed_at at time zone v_tz)::date between p_week_start and v_last
      and not exists (
        select 1 from public.tasks par
        where par.id = t.parent_id and par.id <> t.id and par.deleted_at is null
      )
  ),
  -- Each task's promise: its newest share that was not withdrawn.
  promise as (
    select distinct on (r.task_id) r.task_id, r.late_on
    from public.ready_by_shares r
    where r.owner_id = p_owner and r.withdrawn_at is null
    order by r.task_id, r.shared_at desc, r.id desc
  ),
  -- Wins: done tasks still there, with their quadrant as of the day they were done. Important:
  -- the owner's mark, else in a project that was active then. Urgent: the owner's mark, else
  -- due no later than the second working day counting that day (quadrantOf).
  win as (
    select d.id, d.title, d.completed_at,
           pr.late_on is not null and d.on_day <= pr.late_on as kept,
           coalesce(d.important, exists (
             select 1 from public.projects pj
             where pj.id = d.project_id and pj.owner_id = p_owner and pj.deleted_at is null
               and (pj.completed_at is null or pj.completed_at > d.completed_at)
           )) as important,
           case when d.urgent is not null then d.urgent
                when d.due_date is null then false
                else d.due_date <= sync.urgent_until(d.on_day) end as urgent
    from done d
    left join promise pr on pr.task_id = d.id
    where d.deleted_at is null
  ),
  ranked as (
    select w.*,
           case when w.important and w.urgent then 1 when w.important then 2 when w.urgent then 3 else 4 end as quadrant
    from win w
  ),
  ordered as (
    select r.*, row_number() over (
             order by case when r.quadrant = 1 then 0 when r.quadrant = 2 then 1 when r.kept then 2 else 3 end,
                      r.completed_at desc, r.title, r.id) as n
    from ranked r
  ),
  -- Postponements created in the week, with whether their task is still open and top-level.
  post as (
    select p.task_id, p.kind, (p.to_date - p.from_date) as days, t.title,
           t.completed_at is null and t.deleted_at is null and not exists (
             select 1 from public.tasks par
             where par.id = t.parent_id and par.id <> t.id and par.deleted_at is null
           ) as open_top
    from public.postponements p
    join public.tasks t on t.id = p.task_id
    where p.owner_id = p_owner and p.created_at >= v_since
      and (p.created_at at time zone v_tz)::date between p_week_start and v_last
  ),
  -- Slipped: open top-level tasks postponed in the week, most postpones first, then days slipped.
  slipped as (
    select q.task_id, q.title, count(*) as n, sum(q.days) as days,
           row_number() over (order by count(*) desc, sum(q.days) desc, q.title, q.task_id) as rn
    from post q
    where q.open_top
    group by q.task_id, q.title
  ),
  -- report_summary's promises: counted once the day has come or the task is done.
  prom as (
    select t.completed_at is not null and (t.completed_at at time zone v_tz)::date <= pr.late_on as kept
    from promise pr
    join public.tasks t on t.id = pr.task_id
    where pr.late_on between p_week_start and v_end
      and (pr.late_on <= v_today or t.completed_at is not null)
      and not (t.deleted_at is not null and t.completed_at is null)
  )
  select jsonb_build_object(
    'week_start', p_week_start,
    'week_end', v_end,
    'so_far', v_today <= v_end,
    'completed', (select count(*) from done),
    'planned', v_planned,
    'postpones', (
      select jsonb_build_object(
        'count', count(*),
        'days', coalesce(sum(q.days), 0),
        'owner', count(*) filter (where q.kind = 'owner'),
        'auto', count(*) filter (where q.kind = 'auto'))
      from post q
    ),
    'promises', (select jsonb_build_object('due', count(*), 'kept', count(*) filter (where m.kept)) from prom m),
    'wins', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'task_id', o.id, 'title', o.title, 'quadrant', o.quadrant, 'kept_promise', o.kept, 'completed_at', o.completed_at)
             order by o.n), '[]')
      from ordered o where p_wins is null or o.n <= p_wins
    ),
    'wins_total', (select count(*) from ordered),
    'projects_done', (
      select coalesce(jsonb_agg(jsonb_build_object('id', pj.id, 'name', pj.name) order by pj.completed_at, pj.name, pj.id), '[]')
      from public.projects pj
      where pj.owner_id = p_owner and pj.deleted_at is null and pj.completed_at is not null
        and (pj.completed_at at time zone v_tz)::date between p_week_start and v_last
    ),
    'slipped', (
      select coalesce(jsonb_agg(jsonb_build_object('task_id', s.task_id, 'title', s.title, 'count', s.n, 'days', s.days) order by s.rn), '[]')
      from slipped s where s.rn <= 10
    ),
    'slipped_total', (select count(*) from slipped),
    'late_follow_ups', (
      select count(*) from public.tasks t
      where t.owner_id = p_owner and t.waiting_for is not null and t.completed_at is null and t.deleted_at is null
        and t.follow_up_on < v_today
    )
  )
  into v_result;

  return v_result;
end;
$$;

revoke execute on function sync.week_review_figures(uuid, date, integer) from public, anon, authenticated, service_role;

-- The review's full wins list (online only): the caller's own week, the same checks as weekly_review.
create function public.weekly_review_wins(p_week_start date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_owner uuid := (select auth.uid());
begin
  if v_owner is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  if p_week_start is null or extract(isodow from p_week_start) <> 1 then
    raise exception 'week must start on a Monday' using errcode = '22023';
  end if;
  if p_week_start > sync.owner_today(v_owner) or p_week_start < sync.owner_today(v_owner) - 53 * 7 then
    raise exception 'week must be within the last year' using errcode = '22023';
  end if;
  return sync.week_review_figures(v_owner, p_week_start, null) -> 'wins';
end;
$$;

revoke execute on function public.weekly_review_wins(date) from public, anon, service_role;
grant execute on function public.weekly_review_wins(date) to authenticated;
