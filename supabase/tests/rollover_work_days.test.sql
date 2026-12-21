-- S-22 phase 1: the roll-over moves overdue tasks to the next work day, so a weekend doesn't
-- add a postponement per day. Explicit "today" (2027: Fri 8 Jan, Sat 9, Sun 10, Mon 11).
begin;
create extension if not exists pgtap with schema extensions;
select plan(10);

insert into auth.users (id, aud, role, email)
values
  ('23000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'rw-owner@example.com'),
  ('23000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'rw-custom@example.com');

-- Owner 2 works Tuesdays and Thursdays only.
insert into public.owner_settings (owner_id, work_days) values ('23000000-0000-4000-8000-000000000002', '{2,4}');

insert into public.tasks (id, owner_id, title, raw_input, captured_at, due_date, due_time, field_edited_at, field_source)
values
  ('2d100000-0000-4000-8000-000000000001', '23000000-0000-4000-8000-000000000001', 'due Friday', 'due Friday',
   '2027-01-01 09:00+01', '2027-01-08', '09:30', '{}', '{}'),
  ('2d100000-0000-4000-8000-000000000002', '23000000-0000-4000-8000-000000000001', 'due Tuesday', 'due Tuesday',
   '2027-01-01 09:00+01', '2027-01-12', null, '{}', '{}'),
  ('2d100000-0000-4000-8000-000000000003', '23000000-0000-4000-8000-000000000002', 'due Friday, custom days', 'x',
   '2027-01-01 09:00+01', '2027-01-08', null, '{}', '{}');

select is(sync.next_work_day('23000000-0000-4000-8000-000000000002', '2027-01-08'), '2027-01-12'::date,
          'with Tuesday/Thursday work days, Friday''s next work day is Tuesday');

select is(jobs.rollover_owner('23000000-0000-4000-8000-000000000001', '2027-01-09'), 1, 'on Saturday the Friday task rolls over');
select results_eq(
  $$ select due_date, due_time::text, field_source ->> 'due_date' from public.tasks where id = '2d100000-0000-4000-8000-000000000001' $$,
  $$ values ('2027-01-11'::date, '09:30:00', 'ai') $$,
  'to Monday, the next work day, keeping its time'
);
select results_eq(
  $$ select kind, from_date, to_date, to_date - from_date, reason from public.postponements
     where task_id = '2d100000-0000-4000-8000-000000000001' $$,
  $$ values ('auto', '2027-01-08'::date, '2027-01-11'::date, 3, 'Moved from Fri 8 Jan — not done') $$,
  'as one postponement of 3 days'
);
select is((select after from public.ai_changes where row_id = '2d100000-0000-4000-8000-000000000001' and model = 'rollover'),
          '"2027-01-11"'::jsonb, 'the AI change logs the work day it moved to');

select is(jobs.rollover_owner('23000000-0000-4000-8000-000000000001', '2027-01-10'), 0, 'on Sunday nothing moves');
select is(jobs.rollover_owner('23000000-0000-4000-8000-000000000001', '2027-01-13'), 2, 'on a work day the overdue tasks move');
select is(
  (select due_date from public.tasks where id = '2d100000-0000-4000-8000-000000000002'), '2027-01-13'::date,
  'to that same day, as before'
);

select is(jobs.rollover_owner('23000000-0000-4000-8000-000000000002', '2027-01-09'), 1, 'with custom work days the task rolls over');
select is((select due_date from public.tasks where id = '2d100000-0000-4000-8000-000000000003'), '2027-01-12'::date,
          'to the owner''s next work day (Tuesday)');

select * from finish();
rollback;
