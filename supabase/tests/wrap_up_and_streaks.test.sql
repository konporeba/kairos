-- S-22 phase 1: day plan commitments (union merge, day off, wrap-up once), the wrap-up moves,
-- closing days into plan_days (outcomes, streak, freezes, catch-up, carry) and the close-day job.
-- Closing days takes an explicit "today" (2027 dates, Mon 4 Jan = first), so weekdays are fixed;
-- the wrap-up reads the real clock, so its work days are chosen around the real today.
begin;
create extension if not exists pgtap with schema extensions;
select plan(39);

insert into auth.users (id, aud, role, email)
values
  ('22000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'ws-close@example.com'),
  ('22000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'ws-wrap@example.com'),
  ('22000000-0000-4000-8000-000000000004', 'authenticated', 'authenticated', 'ws-freeze@example.com');

create temp table t_ as select sync.owner_today('22000000-0000-4000-8000-000000000002') as d;
grant select on t_ to authenticated;

-- Owner 2 works every day except the next two: the wrap-up's next work day is today + 3.
insert into public.owner_settings (owner_id, work_days)
select '22000000-0000-4000-8000-000000000002',
       array(select x::smallint from generate_series(1, 7) x
             where x not in (extract(isodow from (select d from t_) + 1), extract(isodow from (select d from t_) + 2)));

select ok((select relrowsecurity from pg_class where oid = 'public.plan_days'::regclass), 'plan_days has RLS');
select is(sync.next_work_day('22000000-0000-4000-8000-000000000001', '2027-01-09'), '2027-01-11'::date,
          'without settings, Saturday''s next work day is Monday');
select is(sync.next_work_day('22000000-0000-4000-8000-000000000001', '2027-01-06'), '2027-01-06'::date,
          'a work day is its own next work day');

-- --- Wrap-up -------------------------------------------------------------------------------

insert into public.tasks (id, owner_id, title, raw_input, captured_at, due_date, completed_at, waiting_for,
                          field_edited_at, field_source)
select v.id::uuid, '22000000-0000-4000-8000-000000000002', v.title, v.title, v.captured,
       (select d from t_) + v.due_offset, v.completed_at, v.waiting,
       jsonb_build_object('due_date', now() - interval '3 days'), jsonb_build_object('due_date', 'owner')
from (values
  ('2f000000-0000-4000-8000-000000000001', 'due today', now() - interval '3 days', 0, null::timestamptz, null),
  ('2f000000-0000-4000-8000-000000000002', 'due yesterday, rolled over', now() - interval '3 days', -1, null, null),
  ('2f000000-0000-4000-8000-000000000003', 'undated, captured today', now(), null, null, null),
  ('2f000000-0000-4000-8000-000000000004', 'waiting, due today', now() - interval '3 days', 0, null, 'Ann'),
  ('2f000000-0000-4000-8000-000000000005', 'due tomorrow', now() - interval '3 days', 1, null, null),
  ('2f000000-0000-4000-8000-000000000006', 'due today, not listed', now() - interval '3 days', 0, null, null),
  ('2f000000-0000-4000-8000-000000000007', 'done', now() - interval '3 days', 0, now(), null)
) as v(id, title, captured, due_offset, completed_at, waiting);

-- This morning's roll-over moved task 2 to today (one auto postponement).
select is(jobs.rollover_owner('22000000-0000-4000-8000-000000000002'), 1, 'the roll-over moved yesterday''s task to today');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"22000000-0000-4000-8000-000000000002","role":"authenticated"}', true);

-- Approve with sets; then an older change adds another task: the sets only grow.
select public.apply_changes(jsonb_build_array(jsonb_build_object(
  'id', 'c2000000-0000-4000-8000-000000000001', 'entity', 'day_plan', 'row_id', 'a2200000-0000-4000-8000-000000000001',
  'edited_at', now(), 'source', 'owner',
  'fields', jsonb_build_object('plan_date', (select d from t_), 'approved_at', now(),
    'planned_ids', jsonb_build_array('2f000000-0000-4000-8000-000000000001', '2f000000-0000-4000-8000-000000000002'),
    'q1_ids', jsonb_build_array('2f000000-0000-4000-8000-000000000001')))));
select public.apply_changes(jsonb_build_array(jsonb_build_object(
  'id', 'c2000000-0000-4000-8000-000000000002', 'entity', 'day_plan', 'row_id', 'a2200000-0000-4000-8000-000000000001',
  'edited_at', now() - interval '1 hour', 'source', 'owner',
  'fields', jsonb_build_object('planned_ids', jsonb_build_array('2f000000-0000-4000-8000-000000000003', '2f000000-0000-4000-8000-000000000001'),
    'q1_ids', jsonb_build_array('2f000000-0000-4000-8000-000000000003')))));

select is((select planned_ids from public.day_plans where id = 'a2200000-0000-4000-8000-000000000001'),
          array['2f000000-0000-4000-8000-000000000001', '2f000000-0000-4000-8000-000000000002', '2f000000-0000-4000-8000-000000000003']::uuid[],
          'planned_ids merge as a union, even from an older edit');
select is((select q1_ids from public.day_plans where id = 'a2200000-0000-4000-8000-000000000001'),
          array['2f000000-0000-4000-8000-000000000001', '2f000000-0000-4000-8000-000000000003']::uuid[],
          'q1_ids merge as a union');

-- Day off: kept for today, ignored for a past day (new row and existing row).
select public.apply_changes(jsonb_build_array(
  jsonb_build_object('id', 'c2000000-0000-4000-8000-000000000003', 'entity', 'day_plan', 'row_id', 'a2200000-0000-4000-8000-000000000001',
    'edited_at', now(), 'source', 'owner', 'fields', jsonb_build_object('day_off', true)),
  jsonb_build_object('id', 'c2000000-0000-4000-8000-000000000004', 'entity', 'day_plan', 'row_id', 'a2200000-0000-4000-8000-000000000002',
    'edited_at', now(), 'source', 'owner', 'fields', jsonb_build_object('plan_date', (select d from t_) - 2, 'day_off', true))));
select ok((select day_off from public.day_plans where id = 'a2200000-0000-4000-8000-000000000001'), 'a day off can be set for today');
select ok(not (select day_off from public.day_plans where id = 'a2200000-0000-4000-8000-000000000002'), 'a day off for a past day is ignored');
select public.apply_changes(jsonb_build_array(jsonb_build_object(
  'id', 'c2000000-0000-4000-8000-000000000005', 'entity', 'day_plan', 'row_id', 'a2200000-0000-4000-8000-000000000001',
  'edited_at', now() + interval '1 second', 'source', 'owner', 'fields', jsonb_build_object('day_off', false))));
select ok(not (select day_off from public.day_plans where id = 'a2200000-0000-4000-8000-000000000001'), 'a later edit clears the day off');

-- Approve wrap-up, then (in the same batch) the owner moves task 5 later themselves.
select public.apply_changes(jsonb_build_array(
  jsonb_build_object('id', 'c2000000-0000-4000-8000-000000000006', 'entity', 'day_plan', 'row_id', 'a2200000-0000-4000-8000-000000000001',
    'edited_at', now() + interval '2 seconds', 'source', 'owner',
    'fields', jsonb_build_object('wrapped_at', now(), 'wrap_moves', jsonb_build_array(
      '2f000000-0000-4000-8000-000000000001', '2f000000-0000-4000-8000-000000000002', '2f000000-0000-4000-8000-000000000003',
      '2f000000-0000-4000-8000-000000000004', '2f000000-0000-4000-8000-000000000005', '2f000000-0000-4000-8000-000000000007'))),
  jsonb_build_object('id', 'c2000000-0000-4000-8000-000000000007', 'entity', 'task', 'row_id', '2f000000-0000-4000-8000-000000000005',
    'edited_at', now() + interval '2 seconds', 'source', 'owner', 'fields', jsonb_build_object('due_date', (select d from t_) + 5))));

reset role;

select results_eq(
  $$ select due_date - (select d from t_), field_source ->> 'due_date' from public.tasks where id = '2f000000-0000-4000-8000-000000000001' $$,
  $$ values (3, 'owner') $$,
  'wrap-up moves a task due today to the next work day, as the owner''s edit'
);
select results_eq(
  $$ select kind, to_date - from_date, reason like 'Wrap-up: moved to %' from public.postponements
     where task_id = '2f000000-0000-4000-8000-000000000001' $$,
  $$ values ('owner', 3, true) $$,
  'and records exactly one owner postponement'
);
select results_eq(
  $$ select kind, to_date - (select d from t_), rescheduled_at is null from public.postponements
     where task_id = '2f000000-0000-4000-8000-000000000002' order by created_at, kind $$,
  $$ values ('auto', 0, true), ('owner', 3, true) $$,
  'a task rolled over this morning keeps that roll-over and gets a second postponement, as skipping would'
);
select results_eq(
  $$ select start_date - (select d from t_), due_date, field_source ->> 'start_date' from public.tasks
     where id = '2f000000-0000-4000-8000-000000000003' $$,
  $$ values (3, null::date, 'owner') $$,
  'an undated task captured today gets the next work day as its start date'
);
select is_empty($$ select 1 from public.postponements where task_id = '2f000000-0000-4000-8000-000000000003' $$,
                'which is not a postponement');
select results_eq(
  $$ select id::text, due_date - (select d from t_) from public.tasks
     where id in ('2f000000-0000-4000-8000-000000000004', '2f000000-0000-4000-8000-000000000006', '2f000000-0000-4000-8000-000000000007')
     order by id $$,
  $$ values ('2f000000-0000-4000-8000-000000000004', 0), ('2f000000-0000-4000-8000-000000000006', 0), ('2f000000-0000-4000-8000-000000000007', 0) $$,
  'waiting, unlisted and done tasks stay'
);
select results_eq(
  $$ select kind, to_date - from_date from public.postponements where task_id = '2f000000-0000-4000-8000-000000000005' $$,
  $$ values ('owner', 4) $$,
  'an owner move after the wrap-up in the same batch is still recorded by the trigger'
);
select ok((select wrapped_at is not null from public.day_plans where id = 'a2200000-0000-4000-8000-000000000001'), 'wrapped_at is stored');
select ok(not exists (select 1 from public.day_plans p, jsonb_object_keys(p.field_edited_at) k where k = 'wrap_moves'),
          'wrap_moves is not stored');

-- A second wrap-up of the same day changes nothing: wrapped_at is set once.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"22000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
create temp table wrapped_ as select wrapped_at from public.day_plans where id = 'a2200000-0000-4000-8000-000000000001';
select public.apply_changes(jsonb_build_array(jsonb_build_object(
  'id', 'c2000000-0000-4000-8000-000000000008', 'entity', 'day_plan', 'row_id', 'a2200000-0000-4000-8000-000000000001',
  'edited_at', now() + interval '1 hour', 'source', 'owner',
  'fields', jsonb_build_object('wrapped_at', now() + interval '1 hour',
    'wrap_moves', jsonb_build_array('2f000000-0000-4000-8000-000000000006')))));
select is((select wrapped_at from public.day_plans where id = 'a2200000-0000-4000-8000-000000000001'),
          (select wrapped_at from wrapped_), 'wrapped_at is set once');
select is((select due_date from public.tasks where id = '2f000000-0000-4000-8000-000000000006'), (select d from t_),
          'a second wrap-up moves nothing');

-- A wrap-up of yesterday synced late: the roll-over already moved its task, so nothing happens.
select public.apply_changes(jsonb_build_array(jsonb_build_object(
  'id', 'c2000000-0000-4000-8000-000000000009', 'entity', 'day_plan', 'row_id', 'a2200000-0000-4000-8000-000000000003',
  'edited_at', now(), 'source', 'owner',
  'fields', jsonb_build_object('plan_date', (select d from t_) - 1, 'wrapped_at', now() - interval '12 hours',
    'wrap_moves', jsonb_build_array('2f000000-0000-4000-8000-000000000006')))));
select is((select count(*)::int from public.postponements where task_id = '2f000000-0000-4000-8000-000000000006'), 0,
          'a late wrap-up skips tasks no longer due on or before its day');

select throws_ok($$ insert into public.plan_days (owner_id, day, outcome, approved, planned, done, q1_planned, q1_done, streak, freezes, hits_toward_freeze)
                    values ('22000000-0000-4000-8000-000000000002', '2027-01-01', 'hit', true, 0, 0, 0, 0, 1, 2, 1) $$,
                 '42501', null, 'the device cannot write plan days');
select throws_ok($$ select jobs.close_days() $$, '42501', null, 'the device cannot run the close-day job');
reset role;

-- --- Closing days (owner 1, Monday–Friday, explicit today) ---------------------------------

-- Tasks: day → planned tasks; completed at noon Warsaw on the given day (or not).
insert into public.tasks (id, owner_id, title, raw_input, captured_at, completed_at, deleted_at, field_edited_at, field_source)
select v.id::uuid, '22000000-0000-4000-8000-000000000001', v.id, v.id, '2027-01-01 09:00+01',
       case when v.done_on is null then null else (v.done_on || ' 12:00+01')::timestamptz end,
       case when v.deleted then now() else null end, '{}', '{}'
from (values
  -- Mon 4: 4/5 done, Q1 done → hit
  ('2e000000-0000-4000-8000-000000000401', '2027-01-04', false),
  ('2e000000-0000-4000-8000-000000000402', '2027-01-04', false),
  ('2e000000-0000-4000-8000-000000000403', '2027-01-04', false),
  ('2e000000-0000-4000-8000-000000000404', '2027-01-04', false),
  ('2e000000-0000-4000-8000-000000000405', null, false),
  -- Tue 5: 4/5 done but the Q1 is open → freeze
  ('2e000000-0000-4000-8000-000000000501', null, false),
  ('2e000000-0000-4000-8000-000000000502', '2027-01-05', false),
  ('2e000000-0000-4000-8000-000000000503', '2027-01-05', false),
  ('2e000000-0000-4000-8000-000000000504', '2027-01-05', false),
  ('2e000000-0000-4000-8000-000000000505', '2027-01-05', false),
  -- Wed 6: 3/5 → freeze
  ('2e000000-0000-4000-8000-000000000601', '2027-01-06', false),
  ('2e000000-0000-4000-8000-000000000602', '2027-01-06', false),
  ('2e000000-0000-4000-8000-000000000603', '2027-01-06', false),
  ('2e000000-0000-4000-8000-000000000604', null, false),
  ('2e000000-0000-4000-8000-000000000605', null, false),
  -- Sun 10: 1/1 → hit on a rest day
  ('2e000000-0000-4000-8000-000000001001', '2027-01-10', false),
  -- Tue 12: 1 done + 1 deleted → 1/1 hit
  ('2e000000-0000-4000-8000-000000001201', '2027-01-12', false),
  ('2e000000-0000-4000-8000-000000001202', null, true),
  -- Wed 13: done the next morning → miss
  ('2e000000-0000-4000-8000-000000001301', '2027-01-14', false)
) as v(id, done_on, deleted);

insert into public.day_plans (id, owner_id, plan_date, approved_at, planned_ids, q1_ids, day_off)
values
  ('a2e00000-0000-4000-8000-000000000004', '22000000-0000-4000-8000-000000000001', '2027-01-04', '2027-01-04 08:00+01',
   array['2e000000-0000-4000-8000-000000000401', '2e000000-0000-4000-8000-000000000402', '2e000000-0000-4000-8000-000000000403',
         '2e000000-0000-4000-8000-000000000404', '2e000000-0000-4000-8000-000000000405']::uuid[],
   array['2e000000-0000-4000-8000-000000000401']::uuid[], false),
  ('a2e00000-0000-4000-8000-000000000005', '22000000-0000-4000-8000-000000000001', '2027-01-05', '2027-01-05 08:00+01',
   array['2e000000-0000-4000-8000-000000000501', '2e000000-0000-4000-8000-000000000502', '2e000000-0000-4000-8000-000000000503',
         '2e000000-0000-4000-8000-000000000504', '2e000000-0000-4000-8000-000000000505']::uuid[],
   array['2e000000-0000-4000-8000-000000000501']::uuid[], false),
  ('a2e00000-0000-4000-8000-000000000006', '22000000-0000-4000-8000-000000000001', '2027-01-06', '2027-01-06 08:00+01',
   array['2e000000-0000-4000-8000-000000000601', '2e000000-0000-4000-8000-000000000602', '2e000000-0000-4000-8000-000000000603',
         '2e000000-0000-4000-8000-000000000604', '2e000000-0000-4000-8000-000000000605']::uuid[], '{}', false),
  -- Thu 7: never approved (pins only) → miss
  ('a2e00000-0000-4000-8000-000000000007', '22000000-0000-4000-8000-000000000001', '2027-01-07', null, '{}', '{}', false),
  -- Fri 8: approved, nothing planned → hit
  ('a2e00000-0000-4000-8000-000000000008', '22000000-0000-4000-8000-000000000001', '2027-01-08', '2027-01-08 08:00+01', '{}', '{}', false),
  ('a2e00000-0000-4000-8000-000000000010', '22000000-0000-4000-8000-000000000001', '2027-01-10', '2027-01-10 08:00+01',
   array['2e000000-0000-4000-8000-000000001001']::uuid[], '{}', false),
  -- Mon 11: day off (approved but nothing done)
  ('a2e00000-0000-4000-8000-000000000011', '22000000-0000-4000-8000-000000000001', '2027-01-11', '2027-01-11 08:00+01',
   array['2e000000-0000-4000-8000-000000000405']::uuid[], '{}', true),
  ('a2e00000-0000-4000-8000-000000000012', '22000000-0000-4000-8000-000000000001', '2027-01-12', '2027-01-12 08:00+01',
   array['2e000000-0000-4000-8000-000000001201', '2e000000-0000-4000-8000-000000001202']::uuid[], '{}', false),
  ('a2e00000-0000-4000-8000-000000000013', '22000000-0000-4000-8000-000000000001', '2027-01-13', '2027-01-13 08:00+01',
   array['2e000000-0000-4000-8000-000000001301']::uuid[], '{}', false);

-- Carry candidates captured Wed 13.
insert into public.tasks (id, owner_id, title, raw_input, captured_at, due_date, start_date, field_edited_at, field_source)
values
  ('2e000000-0000-4000-8000-000000009001', '22000000-0000-4000-8000-000000000001', 'undated', 'undated', '2027-01-13 15:00+01', null, null, '{}', '{}'),
  ('2e000000-0000-4000-8000-000000009002', '22000000-0000-4000-8000-000000000001', 'start cleared', 'start cleared', '2027-01-13 15:00+01', null, null,
   '{"start_date": "2027-01-13T15:00:00+01:00"}', '{"start_date": "owner"}'),
  ('2e000000-0000-4000-8000-000000009003', '22000000-0000-4000-8000-000000000001', 'dated', 'dated', '2027-01-13 15:00+01', '2027-01-20', null, '{}', '{}'),
  ('2e000000-0000-4000-8000-000000009004', '22000000-0000-4000-8000-000000000001', 'captured Tue', 'captured Tue', '2027-01-12 15:00+01', null, '2027-01-12', '{}', '{}');

select is(jobs.close_owner_days('22000000-0000-4000-8000-000000000001', '2027-01-04'), 0,
          'the first run closes nothing when yesterday had no approved plan');
select is(jobs.close_owner_days('22000000-0000-4000-8000-000000000001', '2027-01-05'), 1,
          'the first run closes yesterday when its plan was approved');
select results_eq(
  $$ select outcome, planned, done, q1_planned, q1_done, streak, freezes, hits_toward_freeze
     from public.plan_days where owner_id = '22000000-0000-4000-8000-000000000001' and day = '2027-01-04' $$,
  $$ values ('hit', 5, 4, 1, 1, 1, 2, 1) $$,
  '4 of 5 with the Q1 done hits (80% is inclusive)'
);
select is(jobs.close_owner_days('22000000-0000-4000-8000-000000000001', '2027-01-14'), 9, 'catch-up closes every missed day in order');
select is(jobs.close_owner_days('22000000-0000-4000-8000-000000000001', '2027-01-14'), 0, 'running again closes nothing twice');

select results_eq(
  $$ select day, outcome, approved, planned, done, streak, freezes from public.plan_days
     where owner_id = '22000000-0000-4000-8000-000000000001' and day between '2027-01-05' and '2027-01-13' order by day $$,
  $$ values
     ('2027-01-05'::date, 'freeze', true, 5, 4, 1, 1),
     ('2027-01-06'::date, 'freeze', true, 5, 3, 1, 0),
     ('2027-01-07'::date, 'miss', false, 0, 0, 0, 0),
     ('2027-01-08'::date, 'hit', true, 0, 0, 1, 0),
     ('2027-01-09'::date, 'rest', false, 0, 0, 1, 0),
     ('2027-01-10'::date, 'hit', true, 1, 1, 2, 0),
     ('2027-01-11'::date, 'off', true, 1, 0, 2, 0),
     ('2027-01-12'::date, 'hit', true, 1, 1, 3, 0),
     ('2027-01-13'::date, 'miss', true, 1, 0, 0, 0) $$,
  'outcomes: Q1 open → freeze, 3/5 → freeze, unapproved → miss, 0 planned → hit, rest, hit on a rest day, off, deleted drops out, done next day → miss'
);

select results_eq(
  $$ select start_date, field_source ->> 'start_date' from public.tasks where id = '2e000000-0000-4000-8000-000000009001' $$,
  $$ values ('2027-01-14'::date, 'ai') $$,
  'closing a day carries its undated task to the next work day'
);
select results_eq(
  $$ select before, after, model, kind from public.ai_changes where row_id = '2e000000-0000-4000-8000-000000009001' $$,
  $$ values ('null'::jsonb, '"2027-01-14"'::jsonb, 'close-day', 'applied') $$,
  'and logs it as an AI change'
);
select results_eq(
  $$ select id::text, start_date from public.tasks
     where id in ('2e000000-0000-4000-8000-000000009002', '2e000000-0000-4000-8000-000000009003', '2e000000-0000-4000-8000-000000009004') order by id $$,
  $$ values ('2e000000-0000-4000-8000-000000009002', null::date), ('2e000000-0000-4000-8000-000000009003', null::date),
            ('2e000000-0000-4000-8000-000000009004', '2027-01-12'::date) $$,
  'a start date the owner cleared, a dated task and a started task are not carried'
);

-- Freezes are earned back: one per 5 hits (Thu 14 is the 5th hit since Mon 4).
insert into public.day_plans (id, owner_id, plan_date, approved_at)
values ('a2e00000-0000-4000-8000-000000000014', '22000000-0000-4000-8000-000000000001', '2027-01-14', '2027-01-14 08:00+01');
select jobs.close_owner_days('22000000-0000-4000-8000-000000000001', '2027-01-15');
select results_eq(
  $$ select outcome, streak, freezes, hits_toward_freeze from public.plan_days
     where owner_id = '22000000-0000-4000-8000-000000000001' and day = '2027-01-14' $$,
  $$ values ('hit', 1, 1, 0) $$,
  'the 5th hit earns a freeze back'
);

-- Owner 4: five hits with a full bank stay at 2 freezes. (Each plan records a planned task, as
-- the first close needs one; it doesn't exist, so nothing counts as planned: a hit.)
insert into public.day_plans (id, owner_id, plan_date, approved_at, planned_ids)
select ('a2f00000-0000-4000-8000-00000000000' || g)::uuid, '22000000-0000-4000-8000-000000000004',
       ('2027-02-0' || g)::date, now(), array['2f400000-0000-4000-8000-000000000000']::uuid[]
from generate_series(1, 5) g;
select jobs.close_owner_days('22000000-0000-4000-8000-000000000004', '2027-02-02');
select jobs.close_owner_days('22000000-0000-4000-8000-000000000004', '2027-02-06');
select results_eq(
  $$ select streak, freezes, hits_toward_freeze from public.plan_days
     where owner_id = '22000000-0000-4000-8000-000000000004' and day = '2027-02-05' $$,
  $$ values (5, 2, 0) $$,
  'freezes are capped at 2'
);

-- --- The job -------------------------------------------------------------------------------

select lives_ok($$ select jobs.close_days() $$, 'the close-day job runs');
select results_eq(
  $$ select status, detail from public.job_runs where job_name = 'close-day' and owner_id = '22000000-0000-4000-8000-000000000001' $$,
  $$ values ('ok', 'Nothing to close') $$,
  'and writes one ok job_runs row per owner'
);
select is((select count(*)::int from public.job_runs where job_name = 'close-day' and finished_at < started_at), 0,
          'with real finish times');

-- The device reads only its own plan days.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"22000000-0000-4000-8000-000000000004","role":"authenticated"}', true);
select is((select count(*)::int from public.plan_days), 5, 'the owner reads only their own plan days');
reset role;

select ok(exists (select 1 from cron.job where jobname = 'close-day' and schedule = '10 * * * *'), 'the close-day job is scheduled hourly');

select * from finish();
rollback;
