-- S-26 phase 2: report_summary. The server's half of Reports: completions, postponements,
-- promises and the list/project tables per week or month, in the owner's zone (Warsaw here),
-- for the caller only. now() cannot be pinned, so every row is placed relative to the current
-- Warsaw week (W, its Monday) and month (M, its first day).
begin;
create extension if not exists pgtap with schema extensions;
select plan(27);

insert into auth.users (id, aud, role, email)
values
  ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'test-owner@example.com'),
  ('22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'test-other@example.com');

create function pg_temp.today() returns date language sql as $$ select (now() at time zone 'Europe/Warsaw')::date $$;
create function pg_temp.w() returns date language sql as $$ select date_trunc('week', pg_temp.today()::timestamp)::date $$;
create function pg_temp.m() returns date language sql as $$ select date_trunc('month', pg_temp.today()::timestamp)::date $$;
-- A Warsaw wall-clock time on a day.
create function pg_temp.at(day date, hm text) returns timestamptz language sql as $$
  select (day + hm::time) at time zone 'Europe/Warsaw'
$$;
create function pg_temp.task(
  id text, title text, completed timestamptz default null, list text default null, project text default null,
  parent text default null, repeat_of text default null, deleted timestamptz default null,
  owner text default '11111111-1111-4111-8111-111111111111'
) returns void language sql as $$
  insert into public.tasks (id, owner_id, title, raw_input, captured_at, completed_at, list_id, project_id, parent_id, repeat_of, deleted_at)
  values (id::uuid, owner::uuid, title, title, now() - interval '90 days', completed, list::uuid, project::uuid, parent::uuid, repeat_of::uuid, deleted)
$$;
create function pg_temp.post(task text, days int, kind text, created timestamptz) returns void language sql as $$
  insert into public.postponements (owner_id, task_id, from_date, to_date, kind, created_at)
  values ('11111111-1111-4111-8111-111111111111', task::uuid, '2026-01-01'::date, '2026-01-01'::date + days, kind, created)
$$;
create function pg_temp.share(task text, late date, shared timestamptz, withdrawn timestamptz default null) returns void language sql as $$
  insert into public.ready_by_shares (id, owner_id, task_id, early_on, late_on, confidence, shared_at, withdrawn_at)
  values (gen_random_uuid(), '11111111-1111-4111-8111-111111111111', task::uuid, late, late, 'medium', shared, withdrawn)
$$;
create function pg_temp.period(range text, i int) returns jsonb language sql as $$
  select public.report_summary(range) -> 'periods' -> i
$$;

-- Lists and projects.
insert into public.lists (id, owner_id, name) values
  ('b1000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'Alpha'),
  ('b1000000-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'Beta'),
  ('b1000000-0000-4000-8000-000000000003', '11111111-1111-4111-8111-111111111111', 'Gamma'),
  ('b1000000-0000-4000-8000-000000000004', '11111111-1111-4111-8111-111111111111', 'Delta');
update public.lists set deleted_at = now() where id = 'b1000000-0000-4000-8000-000000000003';
insert into public.projects (id, owner_id, name, started_at) values
  ('c1000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'Move', now() - interval '90 days'),
  ('c1000000-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'Garden', now() - interval '90 days'),
  ('c1000000-0000-4000-8000-000000000003', '11111111-1111-4111-8111-111111111111', 'Archive', now() - interval '90 days');

-- Last week (periods[6]) and this week (periods[7]).
-- A: Sunday 23:30 local, last week. B: Monday 00:10 local, this week.
select pg_temp.task('a1000000-0000-4000-8000-00000000000a', 'A', pg_temp.at(pg_temp.w() - 1, '23:30'),
  'b1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001');
select pg_temp.task('a1000000-0000-4000-8000-00000000000b', 'B', pg_temp.at(pg_temp.w(), '00:10'), 'b1000000-0000-4000-8000-000000000001');
-- A subtask of a live parent (in Garden) does not count; one whose parent was deleted does.
select pg_temp.task('a1000000-0000-4000-8000-0000000000a1', 'Parent', null, null, 'c1000000-0000-4000-8000-000000000002');
select pg_temp.task('a1000000-0000-4000-8000-0000000000b1', 'Sub', pg_temp.at(pg_temp.w() - 3, '12:00'),
  'b1000000-0000-4000-8000-000000000004', 'c1000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-0000000000a1');
select pg_temp.task('a1000000-0000-4000-8000-0000000000a2', 'Gone parent', null, null, null, null, null, now() - interval '10 days');
select pg_temp.task('a1000000-0000-4000-8000-0000000000b2', 'Orphan', pg_temp.at(pg_temp.w() - 3, '12:00'),
  null, null, 'a1000000-0000-4000-8000-0000000000a2');
-- Each repeat copy counts.
select pg_temp.task('a1000000-0000-4000-8000-0000000000c1', 'Gym', pg_temp.at(pg_temp.w() - 4, '18:00'),
  'b1000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000002');
select pg_temp.task('a1000000-0000-4000-8000-0000000000c2', 'Gym', pg_temp.at(pg_temp.w() - 2, '18:00'),
  'b1000000-0000-4000-8000-000000000002', null, null, 'a1000000-0000-4000-8000-0000000000c1');
-- Reopened: not done. Deleted after it was done: still counts.
select pg_temp.task('a1000000-0000-4000-8000-0000000000d1', 'Reopened', null, 'b1000000-0000-4000-8000-000000000002');
select pg_temp.task('a1000000-0000-4000-8000-0000000000d2', 'Done then deleted', pg_temp.at(pg_temp.w() - 5, '09:00'),
  'b1000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000003', null, null, pg_temp.at(pg_temp.w() - 4, '09:00'));
-- Promises: Q1 done a day late; Q2 only a withdrawn share; Q3 open with a promise still ahead.
select pg_temp.task('a1000000-0000-4000-8000-0000000000e1', 'Quote', pg_temp.at(pg_temp.w() - 2, '12:00'), 'b1000000-0000-4000-8000-000000000002');
select pg_temp.task('a1000000-0000-4000-8000-0000000000e2', 'Withdrawn', null);
select pg_temp.task('a1000000-0000-4000-8000-0000000000e3', 'Ahead', null);
select pg_temp.share('a1000000-0000-4000-8000-00000000000a', pg_temp.w() - 1, now() - interval '20 days');
select pg_temp.share('a1000000-0000-4000-8000-0000000000e1', pg_temp.w() - 3, now() - interval '20 days');
-- An older share of Q1, superseded by the newer one.
select pg_temp.share('a1000000-0000-4000-8000-0000000000e1', pg_temp.w() - 2, now() - interval '30 days');
select pg_temp.share('a1000000-0000-4000-8000-0000000000e2', pg_temp.w() - 4, now() - interval '20 days', now() - interval '19 days');
select pg_temp.share('a1000000-0000-4000-8000-0000000000e3', pg_temp.today() + 1, now() - interval '1 day');

-- Postponements last week: Report 3 (1+1+2 days), Budget and Call 2 each (5 days): tied, by title.
select pg_temp.task('a1000000-0000-4000-8000-0000000000f1', 'Report', null, 'b1000000-0000-4000-8000-000000000003');
select pg_temp.task('a1000000-0000-4000-8000-0000000000f2', 'Call', null, 'b1000000-0000-4000-8000-000000000004');
select pg_temp.task('a1000000-0000-4000-8000-0000000000f3', 'Budget', null, 'b1000000-0000-4000-8000-000000000004');
select pg_temp.post('a1000000-0000-4000-8000-0000000000f1', 1, 'owner', pg_temp.at(pg_temp.w() - 6, '10:00'));
select pg_temp.post('a1000000-0000-4000-8000-0000000000f1', 1, 'auto', pg_temp.at(pg_temp.w() - 5, '01:00'));
select pg_temp.post('a1000000-0000-4000-8000-0000000000f1', 2, 'auto', pg_temp.at(pg_temp.w() - 1, '23:30'));
select pg_temp.post('a1000000-0000-4000-8000-0000000000f2', 4, 'auto', pg_temp.at(pg_temp.w() - 4, '01:00'));
select pg_temp.post('a1000000-0000-4000-8000-0000000000f2', 1, 'auto', pg_temp.at(pg_temp.w() - 3, '01:00'));
select pg_temp.post('a1000000-0000-4000-8000-0000000000f3', 2, 'owner', pg_temp.at(pg_temp.w() - 4, '10:00'));
select pg_temp.post('a1000000-0000-4000-8000-0000000000f3', 3, 'owner', pg_temp.at(pg_temp.w() - 3, '10:00'));
-- The live parent's subtask: under the parent's project (Garden), not its own (Move).
select pg_temp.post('a1000000-0000-4000-8000-0000000000b1', 1, 'owner', pg_temp.at(pg_temp.w() - 2, '10:00'));
-- Monday 00:10: this week.
select pg_temp.post('a1000000-0000-4000-8000-0000000000f1', 1, 'auto', pg_temp.at(pg_temp.w(), '00:10'));

-- The other owner: one completion last week, and two either side of this month's start.
select pg_temp.task('a2000000-0000-4000-8000-000000000001', 'Theirs', pg_temp.at(pg_temp.w() - 2, '12:00'),
  owner => '22222222-2222-4222-8222-222222222222');
select pg_temp.task('a2000000-0000-4000-8000-000000000002', 'Month end', pg_temp.at(pg_temp.m() - 1, '23:30'),
  owner => '22222222-2222-4222-8222-222222222222');
select pg_temp.task('a2000000-0000-4000-8000-000000000003', 'Month start', pg_temp.at(pg_temp.m(), '00:10'),
  owner => '22222222-2222-4222-8222-222222222222');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

-- Shape.
select is(jsonb_array_length(public.report_summary('week') -> 'periods'), 8, 'eight weeks');
select is(public.report_summary('week') ->> 'today', pg_temp.today()::text, 'today in the owner''s zone');
select is(pg_temp.period('week', 7) ->> 'start', pg_temp.w()::text, 'the last week is this one, from Monday');
select is(pg_temp.period('week', 7) ->> 'end', (pg_temp.w() + 6)::text, 'to Sunday');
select is(pg_temp.period('week', 0) ->> 'start', (pg_temp.w() - 49)::text, 'the first is seven weeks earlier');
select is((pg_temp.period('week', 7) ->> 'current')::boolean and not (pg_temp.period('week', 6) ->> 'current')::boolean, true,
  'only this week is current');

-- Completions.
select is((pg_temp.period('week', 6) ->> 'completed')::int, 6,
  'last week: Sunday 23:30, the orphan, both repeat copies, the deleted one and the late quote; not the subtask or the reopened task, nor another owner''s');
select is((pg_temp.period('week', 7) ->> 'completed')::int, 1, 'Monday 00:10 is this week');

-- Postponements.
select is((pg_temp.period('week', 6) -> 'postpones') - 'top'::text, '{"count": 8, "days": 15, "owner": 4, "auto": 4}'::jsonb,
  'count, days slipped and who moved them');
select is(pg_temp.period('week', 6) -> 'postpones' -> 'top',
  jsonb_build_array(
    jsonb_build_object('taskId', 'a1000000-0000-4000-8000-0000000000f1', 'title', 'Report', 'count', 3, 'days', 4),
    jsonb_build_object('taskId', 'a1000000-0000-4000-8000-0000000000f3', 'title', 'Budget', 'count', 2, 'days', 5),
    jsonb_build_object('taskId', 'a1000000-0000-4000-8000-0000000000f2', 'title', 'Call', 'count', 2, 'days', 5)),
  'the top three by count, then days, then title');
select is((pg_temp.period('week', 7) -> 'postpones' ->> 'count')::int, 1, 'a postponement at Monday 00:10 is this week''s');
select is(pg_temp.period('week', 5) -> 'postpones', '{"count": 0, "days": 0, "owner": 0, "auto": 0, "top": []}'::jsonb,
  'a quiet week has zeros');

-- Promises.
select is(pg_temp.period('week', 6) -> 'promises', '{"due": 2, "kept": 1}'::jsonb,
  'kept on the day; a day late is not kept; the withdrawn share is ignored');
select is(pg_temp.period('week', 7) -> 'promises', '{"due": 0, "kept": 0}'::jsonb, 'an open promise still ahead does not count yet');

-- Lists and projects.
select is(
  (select jsonb_agg(jsonb_build_array(e ->> 'name', (e ->> 'completed')::int, (e ->> 'postponed')::int))
   from jsonb_array_elements(pg_temp.period('week', 6) -> 'lists') e),
  '[["Beta", 4, 0], ["Alpha", 1, 0], ["Inbox", 1, 0], ["Delta", 0, 5], ["Gamma", 0, 3]]'::jsonb,
  'lists by done, postponed, then name; no list is the Inbox; a deleted list keeps its name'
);
select ok((select bool_and(e ->> 'id' is null) from jsonb_array_elements(pg_temp.period('week', 6) -> 'lists') e where e ->> 'name' = 'Inbox'),
  'the Inbox has no id');
select is(
  (select jsonb_agg(jsonb_build_array(e ->> 'name', (e ->> 'completed')::int, (e ->> 'postponed')::int))
   from jsonb_array_elements(pg_temp.period('week', 6) -> 'projects') e),
  '[["Garden", 1, 1], ["Archive", 1, 0], ["Move", 1, 0]]'::jsonb,
  'projects the same way; a subtask counts under its live parent''s project; tasks without one are left out'
);
select is(pg_temp.period('week', 5) -> 'lists', '[]'::jsonb, 'a quiet week has no lists');

-- Months.
select is(jsonb_array_length(public.report_summary('month') -> 'periods'), 6, 'six months');
select is(pg_temp.period('month', 5) ->> 'start', pg_temp.m()::text, 'the last month is this one');
select is(pg_temp.period('month', 5) ->> 'end', ((pg_temp.m() + interval '1 month')::date - 1)::text, 'to its last day');
select is(pg_temp.period('month', 0) ->> 'start', (pg_temp.m() - interval '5 months')::date::text, 'the first is five months earlier');
select is((select sum((e ->> 'completed')::int)::int from jsonb_array_elements(public.report_summary('month') -> 'periods') e), 7,
  'every completion lands in one month');

-- Month boundaries, as the other owner, who sees only their own.
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);
select is((pg_temp.period('month', 5) ->> 'completed')::int,
  1 + (case when pg_temp.w() - 2 >= pg_temp.m() then 1 else 0 end),
  'the 1st at 00:10 is this month (with their task of last week, when it falls in it)');
select is((pg_temp.period('month', 4) ->> 'completed')::int,
  1 + (case when pg_temp.w() - 2 < pg_temp.m() then 1 else 0 end),
  'the last day at 23:30 is the month before');

-- Refusals.
select throws_ok($$ select public.report_summary('day') $$, '22023', 'range must be week or month', 'an unknown range is refused');
reset role;
set local role anon;
select throws_ok($$ select public.report_summary('week') $$, '42501', null, 'anon may not call it');

select * from finish();
rollback;
