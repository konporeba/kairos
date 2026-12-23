-- S-24 phase 1: habits and check-ins (migration 20270119090000_habits.sql). Owner-only sync;
-- schedules normalised (sorted, one per from, invalid entries dropped); check-ins on the shared
-- id, within 7 days before their edit day in the owner's time zone (judged against edited_at, so
-- a change queued offline still syncs); later count wins; nothing for deleted habits or other
-- owners. The owner has no settings row, so their time zone is Europe/Warsaw.
begin;
create extension if not exists pgtap with schema extensions;
select plan(31);

insert into auth.users (id, aud, role, email) values
  ('24000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'hb-owner@example.com'),
  ('24000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'hb-other@example.com');

-- One change of one entity, as the device sends it.
create function pg_temp.change(entity text, row_id text, edited_at text, fields jsonb, source text default 'owner')
returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object(
    'id', gen_random_uuid(), 'entity', entity, 'row_id', row_id, 'edited_at', edited_at,
    'source', source, 'fields', fields))
$$;
-- A check-in change on the shared id.
create function pg_temp.checkin(habit text, day text, edited_at text, n int default 1)
returns jsonb language sql as $$
  select pg_temp.change('habit_checkin',
    sync.habit_checkin_id('24000000-0000-4000-8000-000000000001', habit::uuid, day::date)::text,
    edited_at, jsonb_build_object('habit_id', habit, 'day', day, 'count', n))
$$;
grant execute on function pg_temp.change(text, text, text, jsonb, text) to authenticated;
grant execute on function pg_temp.checkin(text, text, text, int) to authenticated;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"24000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- --- Habits ------------------------------------------------------------------------------------

select is(
  jsonb_path_query_array(public.apply_changes(pg_temp.change('habit', '24a00000-0000-4000-8000-000000000001',
    '2027-01-01T09:00:00Z', '{"name": "  Read  ", "schedules": [{"from": "2027-01-01", "kind": "daily"}]}')), '$.habit[*].name'),
  '["Read"]'::jsonb,
  'apply_changes creates a habit, trims its name and returns it under "habit"');

select is(
  (select jsonb_build_object('target', target, 'reminder', reminder_time, 'sort', sort_order) from public.habits
   where id = '24a00000-0000-4000-8000-000000000001'),
  '{"target": 1, "reminder": null, "sort": 0}'::jsonb,
  'a new habit defaults to target 1, no reminder, sort 0');

select lives_ok(
  $$ select public.apply_changes(pg_temp.change('habit', '24a00000-0000-4000-8000-000000000002', '2027-01-01T09:00:00Z',
       '{"name": "Gym", "target": 50, "reminder_time": "25:99", "schedules": [
          {"from": "2027-01-11", "kind": "weekly", "per_week": 3},
          {"from": "2027-01-04", "kind": "daily"},
          {"from": "2027-01-04", "kind": "weekdays", "days": [5, 1, 3, 3, 9]},
          {"from": "2027-02-30", "kind": "daily"},
          {"from": "2027-01-20", "kind": "sometimes"},
          {"from": "2027-01-21", "kind": "weekly", "per_week": 8},
          {"from": "2027-01-22", "kind": "weekdays", "days": []},
          "nonsense",
          {"from": "2027-01-25", "kind": "paused", "days": [1]},
          {"from": "2027-01-26", "kind": "paused", "resume": {"kind": "weekly", "per_week": 2, "extra": 1}},
          {"from": "2027-01-27", "kind": "paused", "resume": {"kind": "paused"}}]}')) $$,
  'a habit with some invalid values is accepted');

select is(
  (select schedules from public.habits where id = '24a00000-0000-4000-8000-000000000002'),
  '[{"from": "2027-01-04", "kind": "weekdays", "days": [1, 3, 5]},
    {"from": "2027-01-11", "kind": "weekly", "per_week": 3},
    {"from": "2027-01-25", "kind": "paused"},
    {"from": "2027-01-26", "kind": "paused", "resume": {"kind": "weekly", "per_week": 2}},
    {"from": "2027-01-27", "kind": "paused"}]'::jsonb,
  'schedules are sorted, one per from (the last given wins), with invalid entries and extra keys dropped; a paused entry keeps a valid resume');

select is(
  (select jsonb_build_object('target', target, 'reminder', reminder_time) from public.habits
   where id = '24a00000-0000-4000-8000-000000000002'),
  '{"target": 1, "reminder": null}'::jsonb,
  'an out-of-range target and an invalid reminder time are normalised on insert');

select throws_ok(
  $$ select public.apply_changes(pg_temp.change('habit', '24a00000-0000-4000-8000-000000000003', '2027-01-01T09:00:00Z',
       '{"name": "Nothing", "schedules": [{"from": "2027-01-01", "kind": "never"}]}')) $$,
  '22023', 'a new habit needs a name and a valid schedule',
  'a new habit without a valid schedule is refused');

select throws_ok(
  $$ select public.apply_changes(pg_temp.change('habit', '24a00000-0000-4000-8000-000000000003', '2027-01-01T09:00:00Z',
       '{"name": "   ", "schedules": [{"from": "2027-01-01", "kind": "daily"}]}')) $$,
  '22023', 'a new habit needs a name and a valid schedule',
  'a new habit without a name is refused');

select throws_ok(
  $$ select public.apply_changes(pg_temp.change('habit', '24a00000-0000-4000-8000-000000000001', '2027-01-02T09:00:00Z',
       '{"name": "AI name"}', 'ai')) $$,
  '42501', 'only the owner changes habits',
  'the AI may not change a habit');

select throws_ok(
  $$ select public.apply_changes(pg_temp.change('habit', '24a00000-0000-4000-8000-000000000001', '2027-01-02T09:00:00Z',
       '{"streak": 5}')) $$,
  '22023', 'unknown habit field: streak',
  'an unknown habit field is refused');

select public.apply_changes(pg_temp.change('habit', '24a00000-0000-4000-8000-000000000001', '2027-01-02T09:00:00Z',
  '{"target": 8, "reminder_time": "21:00", "schedules": "bad", "name": ""}'));
select is(
  (select jsonb_build_object('name', name, 'target', target, 'reminder', reminder_time, 'kinds', jsonb_path_query_array(schedules, '$[*].kind'))
   from public.habits where id = '24a00000-0000-4000-8000-000000000001'),
  '{"name": "Read", "target": 8, "reminder": "21:00:00", "kinds": ["daily"]}'::jsonb,
  'an update applies valid fields and leaves an invalid schedule and an empty name as they were');

select public.apply_changes(pg_temp.change('habit', '24a00000-0000-4000-8000-000000000001', '2027-01-01T12:00:00Z',
  '{"target": 3}'));
select is((select target from public.habits where id = '24a00000-0000-4000-8000-000000000001'), 8::smallint,
  'an older habit edit loses to a later one');

select public.apply_changes(pg_temp.change('habit', '24a00000-0000-4000-8000-000000000001', '2027-01-03T09:00:00Z',
  '{"reminder_time": null}'));
select is((select reminder_time from public.habits where id = '24a00000-0000-4000-8000-000000000001'), null,
  'the reminder time can be cleared');

-- --- Check-ins ---------------------------------------------------------------------------------

select is(
  jsonb_path_query_array(public.apply_changes(pg_temp.checkin('24a00000-0000-4000-8000-000000000001', '2027-01-04',
    '2027-01-04T18:00:00Z', 2)), '$.habit_checkin[*].count'),
  '[2]'::jsonb,
  'a check-in on the shared id is stored and returned under "habit_checkin"');

select is(
  sync.habit_checkin_id('24000000-0000-4000-8000-000000000001', '24a00000-0000-4000-8000-000000000001', '2027-01-04'),
  'bf461304-0ad9-4b2e-ba5a-bf70eb464946'::uuid,
  'the shared check-in id matches the device''s (habitCheckinId)');

select throws_ok(
  $$ select public.apply_changes(pg_temp.change('habit_checkin', '24c00000-0000-4000-8000-000000000001', '2027-01-04T18:00:00Z',
       '{"habit_id": "24a00000-0000-4000-8000-000000000001", "day": "2027-01-03", "count": 1}')) $$,
  '22023', 'a check-in''s id must be the shared id of its owner, habit and day',
  'a check-in on any other id is refused');

select throws_ok(
  $$ select public.apply_changes(pg_temp.checkin('24a00000-0000-4000-8000-000000000001', '2027-01-06', '2027-01-04T18:00:00Z')) $$,
  '22023', 'a check-in can only be made for its day or the 7 days after',
  'a check-in for two days after its edit day is refused (one day is slack, 20270120090000)');

select throws_ok(
  $$ select public.apply_changes(pg_temp.checkin('24a00000-0000-4000-8000-000000000001', '2027-01-01', '2027-01-10T09:00:00Z')) $$,
  '22023', 'a check-in can only be made for its day or the 7 days after',
  'a check-in 9 days before its edit day is refused (one day is slack, 20270120090000)');

select lives_ok(
  $$ select public.apply_changes(pg_temp.checkin('24a00000-0000-4000-8000-000000000001', '2027-01-03', '2027-01-10T09:00:00Z')) $$,
  'a check-in 7 days before its edit day is accepted');

-- 2027-01-10 23:30 UTC is already 2027-01-11 in Warsaw.
select lives_ok(
  $$ select public.apply_changes(pg_temp.checkin('24a00000-0000-4000-8000-000000000001', '2027-01-11', '2027-01-10T23:30:00Z')) $$,
  'the edit day is judged in the owner''s time zone');

-- Queued offline long ago for its own day: judged by edited_at, not by now().
select lives_ok(
  $$ select public.apply_changes(pg_temp.checkin('24a00000-0000-4000-8000-000000000001', '2027-01-06', '2027-01-06T20:00:00Z')) $$,
  'a check-in that syncs long after it was made is accepted');

select throws_ok(
  $$ select public.apply_changes(pg_temp.checkin('24a00000-0000-4000-8000-000000000002', '2027-01-03', '2027-01-03T09:00:00Z')) $$,
  '22023', 'a check-in cannot be before the habit starts',
  'a check-in before the habit''s first schedule is refused');

select public.apply_changes(pg_temp.checkin('24a00000-0000-4000-8000-000000000001', '2027-01-04', '2027-01-04T20:00:00Z', 5));
select public.apply_changes(pg_temp.checkin('24a00000-0000-4000-8000-000000000001', '2027-01-04', '2027-01-04T19:00:00Z', 3));
select is(
  (select count from public.habit_checkins where habit_id = '24a00000-0000-4000-8000-000000000001' and day = '2027-01-04'),
  5::smallint,
  'the later count wins; an older one is ignored (counts are not summed)');

select public.apply_changes(pg_temp.checkin('24a00000-0000-4000-8000-000000000001', '2027-01-04', '2027-01-04T21:00:00Z', 150));
select is(
  (select count from public.habit_checkins where habit_id = '24a00000-0000-4000-8000-000000000001' and day = '2027-01-04'),
  99::smallint,
  'a count above 99 is kept at 99');

select public.apply_changes(pg_temp.checkin('24a00000-0000-4000-8000-000000000001', '2027-01-04', '2027-01-04T22:00:00Z', 0));
select is(
  (select count from public.habit_checkins where habit_id = '24a00000-0000-4000-8000-000000000001' and day = '2027-01-04'),
  0::smallint,
  'undoing a check-in sets its count to 0');

select throws_ok(
  $$ select public.apply_changes(pg_temp.change('habit_checkin',
       sync.habit_checkin_id('24000000-0000-4000-8000-000000000001', '24a00000-0000-4000-8000-000000000001', '2027-01-04')::text,
       '2027-01-04T23:00:00Z', '{"day": "2027-01-03"}')) $$,
  '22023', 'a check-in''s day cannot change',
  'a check-in''s day never changes');

select throws_ok(
  $$ select public.apply_changes(pg_temp.change('habit_checkin',
       sync.habit_checkin_id('24000000-0000-4000-8000-000000000001', '24a00000-0000-4000-8000-000000000001', '2027-01-04')::text,
       '2027-01-04T23:00:00Z', '{"count": 1}', 'ai')) $$,
  '42501', 'only the owner checks in habits',
  'the AI may not check in');

select throws_ok(
  $$ delete from public.habit_checkins $$,
  '42501', null,
  'check-ins are never deleted through the API');

-- A deleted habit takes no check-ins.
select public.apply_changes(pg_temp.change('habit', '24a00000-0000-4000-8000-000000000002', '2027-01-12T09:00:00Z',
  '{"deleted_at": "2027-01-12T09:00:00Z"}'));
select throws_ok(
  $$ select public.apply_changes(pg_temp.checkin('24a00000-0000-4000-8000-000000000002', '2027-01-12', '2027-01-12T10:00:00Z')) $$,
  '22023', 'a deleted habit takes no check-ins',
  'a deleted habit takes no check-ins');

-- --- Another owner -----------------------------------------------------------------------------

select set_config('request.jwt.claims', '{"sub":"24000000-0000-4000-8000-000000000002","role":"authenticated"}', true);

select is((select count(*)::int from public.habits) + (select count(*)::int from public.habit_checkins), 0,
  'another owner sees no habits or check-ins');

select throws_ok(
  $$ select public.apply_changes(pg_temp.change('habit_checkin',
       sync.habit_checkin_id('24000000-0000-4000-8000-000000000002', '24a00000-0000-4000-8000-000000000001', '2027-01-04')::text,
       '2027-01-04T18:00:00Z', '{"habit_id": "24a00000-0000-4000-8000-000000000001", "day": "2027-01-04", "count": 1}')) $$,
  '42501', 'check-ins are only for your own habits',
  'another owner cannot check in the owner''s habit');

select throws_ok(
  $$ select public.apply_changes(pg_temp.change('habit', '24a00000-0000-4000-8000-000000000001', '2027-02-01T09:00:00Z',
       '{"name": "Mine now", "schedules": [{"from": "2027-02-01", "kind": "daily"}]}')) $$,
  '23505', null,
  'another owner cannot take over the owner''s habit id');

select * from finish();
rollback;
