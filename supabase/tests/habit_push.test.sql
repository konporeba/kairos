-- S-24 phase 4: habit reminders (migration 20270119100000_habit_push.sql). sync.habit_standing
-- says whether a habit is due and not done on a day (pinned with fixed dates); the reminders job
-- claims one 'habit' moment per habit and day at its reminder time, only while it is due, never
-- twice a day; the sender takes the claim with its habit.
begin;
create extension if not exists pgtap with schema extensions;
select plan(18);

insert into auth.users (id, aud, role, email) values
  ('2b000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'hp-owner@example.com'),
  ('2b000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'hp-off@example.com'),
  ('2b000000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'hp-week-off@example.com');

-- A habit row as the server stores it.
create function pg_temp.habit(id text, owner text, schedules jsonb, reminder time default null, target int default 1, deleted timestamptz default null)
returns void language sql as $$
  insert into public.habits (id, owner_id, name, target, reminder_time, schedules, deleted_at)
  values (id::uuid, owner::uuid, 'Habit ' || right(id, 2), target, reminder, schedules, deleted)
$$;
create function pg_temp.checkin(habit text, owner text, day date, n int default 1)
returns void language sql as $$
  insert into public.habit_checkins (id, owner_id, habit_id, day, count)
  values (sync.habit_checkin_id(owner::uuid, habit::uuid, day), owner::uuid, habit::uuid, day, n)
$$;
create function pg_temp.due(habit text, day date) returns boolean language sql as $$
  select (sync.habit_standing(habit::uuid, day) ->> 'due')::boolean
$$;

-- --- Standing on fixed days (2027-01-04 is a Monday) -------------------------------------------

select pg_temp.habit('2ba00000-0000-4000-8000-000000000001', '2b000000-0000-4000-8000-000000000001', '[{"from": "2027-01-04", "kind": "daily"}]');
select pg_temp.habit('2ba00000-0000-4000-8000-000000000002', '2b000000-0000-4000-8000-000000000001', '[{"from": "2027-01-04", "kind": "weekdays", "days": [1, 3, 5]}]');
select pg_temp.habit('2ba00000-0000-4000-8000-000000000003', '2b000000-0000-4000-8000-000000000001', '[{"from": "2027-01-04", "kind": "weekly", "per_week": 2}]');
select pg_temp.habit('2ba00000-0000-4000-8000-000000000004', '2b000000-0000-4000-8000-000000000001', '[{"from": "2027-01-04", "kind": "daily"}]', null, 8);
select pg_temp.habit('2ba00000-0000-4000-8000-000000000005', '2b000000-0000-4000-8000-000000000001',
  '[{"from": "2027-01-04", "kind": "daily"}, {"from": "2027-01-06", "kind": "paused", "resume": {"kind": "daily"}}]');
select pg_temp.checkin('2ba00000-0000-4000-8000-000000000001', '2b000000-0000-4000-8000-000000000001', '2027-01-05');
select pg_temp.checkin('2ba00000-0000-4000-8000-000000000003', '2b000000-0000-4000-8000-000000000001', '2027-01-04');
select pg_temp.checkin('2ba00000-0000-4000-8000-000000000003', '2b000000-0000-4000-8000-000000000001', '2027-01-06');
select pg_temp.checkin('2ba00000-0000-4000-8000-000000000004', '2b000000-0000-4000-8000-000000000001', '2027-01-04', 3);

select is(pg_temp.due('2ba00000-0000-4000-8000-000000000001', '2027-01-04'), true, 'a daily habit not done is due');
select is(pg_temp.due('2ba00000-0000-4000-8000-000000000001', '2027-01-05'), false, 'a daily habit done that day is not');
select is(pg_temp.due('2ba00000-0000-4000-8000-000000000001', '2027-01-03'), false, 'nor before the habit starts');
select is(pg_temp.due('2ba00000-0000-4000-8000-000000000002', '2027-01-06'), true, 'an MWF habit is due on Wednesday');
select is(pg_temp.due('2ba00000-0000-4000-8000-000000000002', '2027-01-05'), false, 'but not on Tuesday');
select is(pg_temp.due('2ba00000-0000-4000-8000-000000000003', '2027-01-05'), true, 'a 2× a week habit is due until its week is met …');
select is(pg_temp.due('2ba00000-0000-4000-8000-000000000003', '2027-01-07'), false, '… and not once it is');
select is(
  sync.habit_standing('2ba00000-0000-4000-8000-000000000003', '2027-01-07') - 'name',
  '{"due": false, "weekly": true, "count": 0, "target": 1, "week_done": 2, "quota": 2}'::jsonb,
  'the standing carries the week''s progress');
select is(pg_temp.due('2ba00000-0000-4000-8000-000000000004', '2027-01-04'), true, 'a count below the target is still due');
select is(pg_temp.due('2ba00000-0000-4000-8000-000000000005', '2027-01-06'), false, 'a paused (archived) habit is not due');

-- Days off: owner 2 has 2027-01-04 off; owner 3's weekly habit has its only check-in day taken by a day off.
select pg_temp.habit('2ba00000-0000-4000-8000-000000000021', '2b000000-0000-4000-8000-000000000002', '[{"from": "2027-01-04", "kind": "daily"}]');
insert into public.day_plans (id, owner_id, plan_date, day_off) values (gen_random_uuid(), '2b000000-0000-4000-8000-000000000002', '2027-01-04', true);
insert into public.plan_days (owner_id, day, outcome, approved, planned, done, q1_planned, q1_done, streak, freezes, hits_toward_freeze)
values ('2b000000-0000-4000-8000-000000000002', '2027-01-05', 'off', false, 0, 0, 0, 0, 0, 2, 0);
select is(pg_temp.due('2ba00000-0000-4000-8000-000000000021', '2027-01-04'), false, 'a day off (day plan) pauses a habit');
select is(pg_temp.due('2ba00000-0000-4000-8000-000000000021', '2027-01-05'), false, 'so does a closed day off (plan day)');
select pg_temp.habit('2ba00000-0000-4000-8000-000000000031', '2b000000-0000-4000-8000-000000000003', '[{"from": "2027-01-04", "kind": "weekly", "per_week": 1}]');
insert into public.day_plans (id, owner_id, plan_date, day_off) values (gen_random_uuid(), '2b000000-0000-4000-8000-000000000003', '2027-01-08', true);
select is(pg_temp.due('2ba00000-0000-4000-8000-000000000031', '2027-01-05'), false, 'a day off in the week lowers a weekly habit''s quota');

-- --- The job, at the current time --------------------------------------------------------------

delete from public.habit_checkins where owner_id::text like '2b000000-%';
delete from public.habits where owner_id::text like '2b000000-%';
delete from public.day_plans where owner_id::text like '2b000000-%';
delete from public.plan_days where owner_id::text like '2b000000-%';

-- 5 minutes ago in owner 1's zone: Warsaw, or Tokyo when it is near midnight in Warsaw, so the
-- habits' times (−30 … +20 minutes) never cross into another day (review F8).
create temporary table z as
  select case when (now() at time zone 'Europe/Warsaw')::time between time '01:00' and time '23:00'
              then 'Europe/Warsaw' else 'Asia/Tokyo' end as tz;
insert into public.owner_settings (owner_id, time_zone, work_start, work_end, work_days, field_edited_at, field_source)
select '2b000000-0000-4000-8000-000000000001', z.tz, time '00:00', ((now() at time zone z.tz) + interval '3 hours')::time,
       '{1,2,3,4,5,6,7}', '{}', '{}'
from z;
create temporary table l as select date_trunc('minute', (now() at time zone z.tz) - interval '5 minutes') as at from z;
select pg_temp.habit(v.id, '2b000000-0000-4000-8000-000000000001', jsonb_build_array(jsonb_build_object('from', (l.at::date - 10)::text, 'kind', 'daily') || v.extra),
                     (l.at + v.shift)::time, 1, v.deleted)
from l, (values
  ('2ba00000-0000-4000-8000-000000000041', '{}'::jsonb, interval '0', null::timestamptz),          -- due: claimed
  ('2ba00000-0000-4000-8000-000000000042', '{}', interval '0', null),                              -- done today
  ('2ba00000-0000-4000-8000-000000000043', '{}', interval '0', now()),                             -- deleted
  ('2ba00000-0000-4000-8000-000000000044', '{}', interval '-30 minutes', null),                    -- time long past
  ('2ba00000-0000-4000-8000-000000000045', '{}', interval '20 minutes', null)                      -- not yet
) as v(id, extra, shift, deleted);
select pg_temp.habit('2ba00000-0000-4000-8000-000000000046', '2b000000-0000-4000-8000-000000000001',
  jsonb_build_array(jsonb_build_object('from', (l.at::date - 10)::text, 'kind', 'daily'), jsonb_build_object('from', l.at::date::text, 'kind', 'paused')),
  l.at::time) from l;                                                                                -- archived today
select pg_temp.habit('2ba00000-0000-4000-8000-000000000047', '2b000000-0000-4000-8000-000000000001',
  jsonb_build_array(jsonb_build_object('from', (l.at::date - 10)::text, 'kind', 'daily'))) from l;  -- no reminder
select pg_temp.checkin('2ba00000-0000-4000-8000-000000000042', '2b000000-0000-4000-8000-000000000001', l.at::date) from l;

select jobs.reminders_due(false);
select results_eq(
  $$ select habit_id::text, kind, task_id from public.reminder_sends where owner_id::text like '2b000000-%' and kind = 'habit' $$,
  $$ values ('2ba00000-0000-4000-8000-000000000041', 'habit', null::uuid) $$,
  'only the habit due and undone at its reminder time is claimed (not done, deleted, long past, later, archived or without a time)');
select is((select fire_at from public.reminder_sends where habit_id = '2ba00000-0000-4000-8000-000000000041'),
          (select l.at at time zone z.tz from l, z), 'at the reminder time in the owner''s zone');

-- Run again, and with the reminder time moved later (still in the window): no second nudge.
select jobs.reminders_due(false);
update public.habits set reminder_time = (select at + interval '3 minutes' from l)::time where id = '2ba00000-0000-4000-8000-000000000041';
select jobs.reminders_due(false);
select is((select count(*)::int from public.reminder_sends where owner_id::text like '2b000000-%' and kind = 'habit'), 1, 'one nudge a habit a day');

select results_eq(
  $$ select kind, task_id, habit_id::text from public.take_reminder_claims() where owner_id = '2b000000-0000-4000-8000-000000000001' and kind = 'habit' $$,
  $$ values ('habit', null::uuid, '2ba00000-0000-4000-8000-000000000041') $$,
  'the sender takes the claim with its habit and no task');

select throws_ok(
  $$ insert into public.reminder_sends (owner_id, task_id, kind, fire_at)
     values ('2b000000-0000-4000-8000-000000000001', null, 'habit', now()) $$,
  '23514', null, 'a habit reminder needs its habit');

select * from finish();
rollback;
