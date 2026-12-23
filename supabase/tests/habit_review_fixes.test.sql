-- S-24 review fixes (migration 20270120090000_habit_review_fixes.sql):
--   F1 a check-in is accepted one day either side of its 7-day window (device in another zone);
--   F2 each schedule entry carries its target, and a day is judged by the target in force on it;
--   F3 a day plan's day_off wins over a closed day's 'off' outcome;
--   F4 only normalised schedules can be stored;
--   F6 the reminder check counts only the habit owner's check-ins.
-- 2027-01-04 is a Monday. The owner has no settings row, so their time zone is Europe/Warsaw.
begin;
create extension if not exists pgtap with schema extensions;
select plan(17);

insert into auth.users (id, aud, role, email) values
  ('2c000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'hr-owner@example.com'),
  ('2c000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'hr-other@example.com');

create function pg_temp.change(entity text, row_id text, edited_at text, fields jsonb)
returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object(
    'id', gen_random_uuid(), 'entity', entity, 'row_id', row_id, 'edited_at', edited_at,
    'source', 'owner', 'fields', fields))
$$;
create function pg_temp.checkin(habit text, day text, edited_at text, n int default 1)
returns jsonb language sql as $$
  select pg_temp.change('habit_checkin',
    sync.habit_checkin_id('2c000000-0000-4000-8000-000000000001', habit::uuid, day::date)::text,
    edited_at, jsonb_build_object('habit_id', habit, 'day', day, 'count', n))
$$;
grant execute on function pg_temp.change(text, text, text, jsonb) to authenticated;
grant execute on function pg_temp.checkin(text, text, text, int) to authenticated;
create function pg_temp.standing(habit text, day date) returns jsonb language sql as $$
  select sync.habit_standing(habit::uuid, day) - 'name'
$$;

-- --- F2: targets in schedule entries -----------------------------------------------------------

select is(
  sync.habit_schedules('[{"from": "2027-01-04", "kind": "daily", "target": 8},
                         {"from": "2027-01-05", "kind": "weekdays", "days": [1], "target": 21},
                         {"from": "2027-01-06", "kind": "weekly", "per_week": 2, "target": 2.5},
                         {"from": "2027-01-07", "kind": "paused", "target": 3, "resume": {"kind": "daily", "target": 3}}]'),
  '[{"from": "2027-01-04", "kind": "daily", "target": 8},
    {"from": "2027-01-05", "kind": "weekdays", "days": [1]},
    {"from": "2027-01-06", "kind": "weekly", "per_week": 2},
    {"from": "2027-01-07", "kind": "paused", "resume": {"kind": "daily", "target": 3}}]'::jsonb,
  'a target 1–20 is kept on an entry and in a paused resume, else dropped (as normaliseSchedules)');

select is(
  array[sync.habit_target_on('[{"from": "2027-01-04", "kind": "daily", "target": 1}, {"from": "2027-01-07", "kind": "daily", "target": 3}]', 3, '2027-01-06'),
        sync.habit_target_on('[{"from": "2027-01-04", "kind": "daily", "target": 1}, {"from": "2027-01-07", "kind": "daily", "target": 3}]', 3, '2027-01-07'),
        sync.habit_target_on('[{"from": "2027-01-04", "kind": "daily"}]', 5, '2027-01-06'),
        sync.habit_target_on('[{"from": "2027-01-04", "kind": "paused", "resume": {"kind": "daily", "target": 4}}]', 5, '2027-01-06')],
  array[1, 3, 5, 4],
  'the target in force on a day: its entry''s, a paused entry''s resume, else the habit''s (as targetOn)');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"2c000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- A daily habit raised from 1 to 3 on Thursday 7 Jan; a 2× a week habit raised from 1 to 2 on Wednesday 6 Jan.
select lives_ok(
  $$ select public.apply_changes(
       pg_temp.change('habit', '2ca00000-0000-4000-8000-000000000001', '2027-01-07T09:00:00Z',
         '{"name": "Water", "target": 3, "schedules": [{"from": "2027-01-04", "kind": "daily", "target": 1}, {"from": "2027-01-07", "kind": "daily", "target": 3}]}')
       || pg_temp.change('habit', '2ca00000-0000-4000-8000-000000000002', '2027-01-07T09:00:00Z',
         '{"name": "Gym", "target": 2, "schedules": [{"from": "2027-01-04", "kind": "weekly", "per_week": 2, "target": 1}, {"from": "2027-01-06", "kind": "weekly", "per_week": 2, "target": 2}]}')
       || pg_temp.checkin('2ca00000-0000-4000-8000-000000000001', '2027-01-07', '2027-01-07T20:00:00Z', 2)
       || pg_temp.checkin('2ca00000-0000-4000-8000-000000000002', '2027-01-04', '2027-01-07T20:00:00Z', 1)
       || pg_temp.checkin('2ca00000-0000-4000-8000-000000000002', '2027-01-07', '2027-01-07T20:00:00Z', 1)) $$,
  'habits with a raised target and their check-ins sync');

-- --- F1: a day of slack each side --------------------------------------------------------------

select lives_ok(
  $$ select public.apply_changes(pg_temp.checkin('2ca00000-0000-4000-8000-000000000001', '2027-01-08', '2027-01-07T09:00:00Z')) $$,
  'a check-in a day after its edit day is accepted (a device east of the owner''s zone)');
select lives_ok(
  $$ select public.apply_changes(pg_temp.checkin('2ca00000-0000-4000-8000-000000000001', '2027-01-04', '2027-01-12T09:00:00Z')) $$,
  'a check-in 8 days before its edit day is accepted (a device west of the owner''s zone)');
select throws_ok(
  $$ select public.apply_changes(pg_temp.checkin('2ca00000-0000-4000-8000-000000000001', '2027-01-09', '2027-01-07T09:00:00Z')) $$,
  '22023', 'a check-in can only be made for its day or the 7 days after',
  'two days after its edit day is still refused');

reset role;

select is(pg_temp.standing('2ca00000-0000-4000-8000-000000000001', '2027-01-07'),
  '{"due": true, "weekly": false, "count": 2, "target": 3, "week_done": 0, "quota": 0}'::jsonb,
  'two of a raised target of 3 is still due, against the target in force that day');
select is(pg_temp.standing('2ca00000-0000-4000-8000-000000000001', '2027-01-04'),
  '{"due": false, "weekly": false, "count": 1, "target": 1, "week_done": 0, "quota": 0}'::jsonb,
  'a single tap before the raise stays done: the past keeps its target');
select is(pg_temp.standing('2ca00000-0000-4000-8000-000000000002', '2027-01-07'),
  '{"due": true, "weekly": true, "count": 1, "target": 2, "week_done": 1, "quota": 2}'::jsonb,
  'a weekly habit counts Monday''s tap (target 1 then) toward the week, not Thursday''s (target 2 now)');

-- --- F3: a day plan's say wins -----------------------------------------------------------------

-- 8 Jan was closed as off, then the day off was taken back on its day plan.
insert into public.plan_days (owner_id, day, outcome, approved, planned, done, q1_planned, q1_done, streak, freezes, hits_toward_freeze)
values ('2c000000-0000-4000-8000-000000000001', '2027-01-08', 'off', false, 0, 0, 0, 0, 0, 2, 0),
       ('2c000000-0000-4000-8000-000000000001', '2027-01-05', 'off', false, 0, 0, 0, 0, 0, 2, 0);
insert into public.day_plans (id, owner_id, plan_date, day_off)
values (gen_random_uuid(), '2c000000-0000-4000-8000-000000000001', '2027-01-08', false);
select is((pg_temp.standing('2ca00000-0000-4000-8000-000000000001', '2027-01-09') ->> 'due')::boolean, true,
  'a daily habit is due on an ordinary day');
delete from public.habit_checkins where habit_id = '2ca00000-0000-4000-8000-000000000001' and day = '2027-01-08';
select is((pg_temp.standing('2ca00000-0000-4000-8000-000000000001', '2027-01-08') ->> 'due')::boolean, true,
  'a closed day off taken back on its day plan is a habit day again (as daysOff)');
select is((pg_temp.standing('2ca00000-0000-4000-8000-000000000001', '2027-01-05') ->> 'due')::boolean, false,
  'a closed day off with no day plan still pauses the habit');
select is((pg_temp.standing('2ca00000-0000-4000-8000-000000000002', '2027-01-07') ->> 'quota')::integer, 1,
  'only the day still off lowers the weekly quota');

-- --- F6: only the owner's check-ins ------------------------------------------------------------

insert into public.habit_checkins (id, owner_id, habit_id, day, count)
values (gen_random_uuid(), '2c000000-0000-4000-8000-000000000002', '2ca00000-0000-4000-8000-000000000001', '2027-01-09', 3);
select is(pg_temp.standing('2ca00000-0000-4000-8000-000000000001', '2027-01-09') -> 'count', '0'::jsonb,
  'another account''s check-in on the habit is not counted');

-- --- F4: only normalised schedules -------------------------------------------------------------

select throws_ok(
  $$ update public.habits set schedules = '[{"from": "2027-01-04", "kind": "weekly", "per_week": "x"}]'
     where id = '2ca00000-0000-4000-8000-000000000001' $$,
  '23514', null, 'a malformed schedule cannot be stored');
select throws_ok(
  $$ update public.habits set schedules = '[{"from": "2027-01-07", "kind": "daily"}, {"from": "2027-01-04", "kind": "daily"}]'
     where id = '2ca00000-0000-4000-8000-000000000001' $$,
  '23514', null, 'nor an unsorted one');
select lives_ok(
  $$ update public.habits set schedules = '[{"from": "2027-01-04", "kind": "daily", "target": 1}]'
     where id = '2ca00000-0000-4000-8000-000000000001' $$,
  'a normalised schedule is stored');

select * from finish();
rollback;
