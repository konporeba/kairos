-- S-06 phase 1: postponements (owner moves, Move to…) and the nightly overdue roll-over.
-- Dates are relative to the owner's today, because the job reads the clock.
begin;
create extension if not exists pgtap with schema extensions;
select plan(28);

insert into auth.users (id, aud, role, email)
values
  ('16000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'pp-owner@example.com'),
  ('16000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'pp-other@example.com');

-- Tasks as the owner left them: captured two days ago, due dates set by the owner.
create temp table today_ as select sync.owner_today('16000000-0000-4000-8000-000000000001') as d;
grant select on today_ to authenticated;

insert into public.tasks (id, owner_id, title, raw_input, captured_at, due_date, due_time, completed_at, deleted_at, field_edited_at, field_source)
select v.id::uuid, v.owner::uuid, v.title, v.title, now() - interval '2 days',
       (select d from today_) + v.due_offset, v.due_time::time, v.completed_at, v.deleted_at,
       jsonb_build_object('captured_at', now() - interval '2 days', 'due_date', now() - interval '2 days'),
       jsonb_build_object('captured_at', 'owner', 'due_date', 'owner')
from (values
  ('d6000000-0000-4000-8000-000000000001', '16000000-0000-4000-8000-000000000001', 'overdue 1 day, timed', -1, '09:30', null::timestamptz, null::timestamptz),
  ('d6000000-0000-4000-8000-000000000002', '16000000-0000-4000-8000-000000000001', 'overdue 3 days', -3, null, null, null),
  ('d6000000-0000-4000-8000-000000000003', '16000000-0000-4000-8000-000000000001', 'overdue but done', -1, null, now(), null),
  ('d6000000-0000-4000-8000-000000000004', '16000000-0000-4000-8000-000000000001', 'overdue but deleted', -1, null, null, now()),
  ('d6000000-0000-4000-8000-000000000005', '16000000-0000-4000-8000-000000000001', 'due today', 0, null, null, null),
  ('d6000000-0000-4000-8000-000000000006', '16000000-0000-4000-8000-000000000001', 'moved later', 1, null, null, null),
  ('d6000000-0000-4000-8000-000000000007', '16000000-0000-4000-8000-000000000001', 'moved earlier', 5, null, null, null),
  ('d6000000-0000-4000-8000-000000000008', '16000000-0000-4000-8000-000000000001', 'cleared', 5, null, null, null),
  ('d6000000-0000-4000-8000-000000000009', '16000000-0000-4000-8000-000000000001', 'time only', 5, '10:00', null, null),
  ('d6000000-0000-4000-8000-000000000010', '16000000-0000-4000-8000-000000000001', 'offline edit', -1, null, null, null),
  ('d6000000-0000-4000-8000-000000000011', '16000000-0000-4000-8000-000000000001', 'ai moves it', 2, null, null, null),
  ('d6000000-0000-4000-8000-000000000021', '16000000-0000-4000-8000-000000000002', 'other owner overdue', -1, null, null, null)
) as v(id, owner, title, due_offset, due_time, completed_at, deleted_at);

select ok((select relrowsecurity from pg_class where oid = 'public.postponements'::regclass), 'postponements has RLS');

-- --- Owner moves -----------------------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"16000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

select public.apply_changes(jsonb_build_array(
  jsonb_build_object('id', 'c6000000-0000-4000-8000-000000000006', 'entity', 'task', 'row_id', 'd6000000-0000-4000-8000-000000000006',
    'edited_at', now() - interval '1 day', 'source', 'owner', 'fields', jsonb_build_object('due_date', (select d from today_) + 3)),
  jsonb_build_object('id', 'c6000000-0000-4000-8000-000000000007', 'entity', 'task', 'row_id', 'd6000000-0000-4000-8000-000000000007',
    'edited_at', now() - interval '1 day', 'source', 'owner', 'fields', jsonb_build_object('due_date', (select d from today_) + 2)),
  jsonb_build_object('id', 'c6000000-0000-4000-8000-000000000008', 'entity', 'task', 'row_id', 'd6000000-0000-4000-8000-000000000008',
    'edited_at', now() - interval '1 day', 'source', 'owner', 'fields', jsonb_build_object('due_date', null)),
  jsonb_build_object('id', 'c6000000-0000-4000-8000-000000000009', 'entity', 'task', 'row_id', 'd6000000-0000-4000-8000-000000000009',
    'edited_at', now() - interval '1 day', 'source', 'owner', 'fields', jsonb_build_object('due_time', '15:00'))
));

select results_eq(
  $$ select kind, to_date - from_date from public.postponements where task_id = 'd6000000-0000-4000-8000-000000000006' $$,
  $$ values ('owner', 2) $$,
  'moving a due date 2 days later records one owner postponement of 2 days'
);
select is_empty(
  $$ select 1 from public.postponements where task_id in ('d6000000-0000-4000-8000-000000000007', 'd6000000-0000-4000-8000-000000000008', 'd6000000-0000-4000-8000-000000000009') $$,
  'moving earlier, clearing the date or changing only the time records nothing'
);

select throws_ok(
  $$ insert into public.postponements (owner_id, task_id, from_date, to_date, kind)
     values ('16000000-0000-4000-8000-000000000001', 'd6000000-0000-4000-8000-000000000005', current_date, current_date + 1, 'owner') $$,
  '42501', null, 'the device cannot write postponements'
);
select throws_ok(
  $$ update public.postponements set to_date = to_date + 10 $$,
  '42501', null, 'the device cannot change postponements'
);
select throws_ok($$ select jobs.rollover_overdue() $$, '42501', null, 'the device cannot run the roll-over');

reset role;

-- A due-date change the AI made (not the owner) is not an owner postponement.
update public.tasks set due_date = due_date + 4, field_source = field_source || '{"due_date": "ai"}'
where id = 'd6000000-0000-4000-8000-000000000011';
select is_empty(
  $$ select 1 from public.postponements where task_id = 'd6000000-0000-4000-8000-000000000011' $$,
  'an AI due-date change is not recorded by the owner trigger'
);

-- --- Roll-over -------------------------------------------------------------------------------

-- S-22: the roll-over moves to the next work day; every day is a work day here, so these
-- expectations (moved to today) hold on any weekday.
insert into public.owner_settings (owner_id, work_days) select u.id, '{1,2,3,4,5,6,7}' from auth.users u
on conflict (owner_id) do update set work_days = excluded.work_days;
select lives_ok($$ select jobs.rollover_overdue() $$, 'the roll-over runs');

select results_eq(
  $$ select due_date = (select d from today_), due_time::text, field_source ->> 'due_date'
     from public.tasks where id = 'd6000000-0000-4000-8000-000000000001' $$,
  $$ values (true, '09:30:00', 'ai') $$,
  'an overdue open task is moved to today, keeps its time, and is stamped as an AI change'
);

select results_eq(
  $$ select a.field, a.before #>> '{}', a.after #>> '{}', a.model, a.kind, a.status
     from public.ai_changes a where a.row_id = 'd6000000-0000-4000-8000-000000000001' $$,
  $$ values ('due_date', ((select d from today_) - 1)::text, (select d from today_)::text, 'rollover', 'applied', 'active') $$,
  'the move is logged in ai_changes with before and after'
);

select results_eq(
  $$ select p.kind, p.from_date = (select d from today_) - 1, p.to_date = (select d from today_), p.ai_change_id = a.id
     from public.postponements p join public.ai_changes a on a.row_id = p.task_id
     where p.task_id = 'd6000000-0000-4000-8000-000000000001' $$,
  $$ values ('auto', true, true, true) $$,
  'and counted as an auto postponement linked to that log entry'
);

select is(
  (select reason from public.postponements where task_id = 'd6000000-0000-4000-8000-000000000001'),
  'Moved from ' || to_char((select d from today_) - 1, 'Dy FMDD Mon') || ' — not done',
  'the reason names the old date'
);

select results_eq(
  $$ select count(*)::int, sum(to_date - from_date)::int from public.postponements where task_id = 'd6000000-0000-4000-8000-000000000002' $$,
  $$ values (1, 3) $$,
  'a task 3 days overdue counts once, with 3 days'
);

select results_eq(
  $$ select id::text, due_date - (select d from today_) from public.tasks
     where id in ('d6000000-0000-4000-8000-000000000003', 'd6000000-0000-4000-8000-000000000004', 'd6000000-0000-4000-8000-000000000005')
     order by id $$,
  $$ values ('d6000000-0000-4000-8000-000000000003', -1), ('d6000000-0000-4000-8000-000000000004', -1), ('d6000000-0000-4000-8000-000000000005', 0) $$,
  'done, deleted and not-yet-overdue tasks are untouched'
);

select results_eq(
  $$ select status, detail from public.job_runs where job_name = 'rollover' and owner_id = '16000000-0000-4000-8000-000000000001' $$,
  $$ values ('ok', 'Moved 3 overdue tasks to today') $$,
  'one ok job_runs row for the owner, with the count'
);

select is(
  (select due_date - (select d from today_) from public.tasks where id = 'd6000000-0000-4000-8000-000000000021'),
  0,
  'the other owner''s overdue task is moved too'
);

select lives_ok($$ select jobs.rollover_overdue() $$, 'a second run the same day runs');
select is((select count(*)::int from public.postponements where kind = 'auto' and task_id::text like 'd6000000-%'), 4, 'and moves nothing again');
select is(
  (select detail from public.job_runs where job_name = 'rollover' and owner_id = '16000000-0000-4000-8000-000000000001' order by id desc limit 1),
  'Nothing overdue',
  'its job_runs row says nothing was overdue'
);

-- --- Move to… and later moves ------------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"16000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- Move to… on today's roll-over: the chosen date replaces it.
select public.apply_changes(jsonb_build_array(
  jsonb_build_object('id', 'c6000000-0000-4000-8000-000000000101', 'entity', 'task', 'row_id', 'd6000000-0000-4000-8000-000000000001',
    'edited_at', now() + interval '1 hour', 'source', 'owner', 'fields', jsonb_build_object('due_date', (select d from today_) + 4))
));
select results_eq(
  $$ select count(*)::int, min(kind), min(to_date - from_date), bool_and(rescheduled_at is not null)
     from public.postponements where task_id = 'd6000000-0000-4000-8000-000000000001' $$,
  $$ values (1, 'auto', 5, true) $$,
  'Move to… keeps one postponement, now counting the days to the chosen date'
);

-- An offline owner edit made before the roll-over (after capture) still wins when it arrives.
select public.apply_changes(jsonb_build_array(
  jsonb_build_object('id', 'c6000000-0000-4000-8000-000000000110', 'entity', 'task', 'row_id', 'd6000000-0000-4000-8000-000000000010',
    'edited_at', now() - interval '1 hour', 'source', 'owner', 'fields', jsonb_build_object('due_date', (select d from today_) + 1))
));
select results_eq(
  $$ select due_date - (select d from today_), field_source ->> 'due_date' from public.tasks where id = 'd6000000-0000-4000-8000-000000000010' $$,
  $$ values (1, 'owner') $$,
  'an offline owner edit older than the roll-over still wins (owner beats an AI-set field)'
);
select results_eq(
  $$ select count(*)::int, min(to_date - from_date) from public.postponements where task_id = 'd6000000-0000-4000-8000-000000000010' $$,
  $$ values (1, 2) $$,
  'and it replaces that day''s roll-over rather than adding a postponement'
);

select is(
  (select count(*)::int from public.postponements where owner_id = '16000000-0000-4000-8000-000000000002'),
  0,
  'the owner sees no other owner''s postponements'
);

reset role;

-- A roll-over from an earlier day (a weekend, S-22) that still sits on today: Move to… replaces it,
-- as the device offers (todaysRollover matches on the target date, not on when it ran).
update public.postponements set created_at = now() - interval '1 day' where task_id = 'd6000000-0000-4000-8000-000000000002';

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"16000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select public.apply_changes(jsonb_build_array(
  jsonb_build_object('id', 'c6000000-0000-4000-8000-000000000102', 'entity', 'task', 'row_id', 'd6000000-0000-4000-8000-000000000002',
    'edited_at', now() + interval '1 hour', 'source', 'owner', 'fields', jsonb_build_object('due_date', (select d from today_) + 2))
));
select results_eq(
  $$ select kind, to_date - from_date, rescheduled_at is not null from public.postponements where task_id = 'd6000000-0000-4000-8000-000000000002' order by created_at $$,
  $$ values ('auto', 5, true) $$,
  'Move to… on a task rolled over on an earlier day to today replaces that roll-over'
);

-- Move to… only applies while the task sits on the roll-over's date: a second move later is new.
select public.apply_changes(jsonb_build_array(
  jsonb_build_object('id', 'c6000000-0000-4000-8000-000000000103', 'entity', 'task', 'row_id', 'd6000000-0000-4000-8000-000000000001',
    'edited_at', now() + interval '2 hours', 'source', 'owner', 'fields', jsonb_build_object('due_date', (select d from today_) + 6))
));
select results_eq(
  $$ select kind, to_date - from_date from public.postponements where task_id = 'd6000000-0000-4000-8000-000000000001' order by created_at, kind $$,
  $$ values ('auto', 5), ('owner', 2) $$,
  'after Move to…, a further move later is a separate owner postponement'
);

reset role;

-- A failing owner is recorded as failed; the job keeps going.
create function pg_temp.boom() returns trigger language plpgsql as $$ begin raise exception 'test failure'; end; $$;
create trigger boom before update on public.tasks for each row
  when (old.owner_id = '16000000-0000-4000-8000-000000000002') execute function pg_temp.boom();
alter table public.tasks disable trigger boom;
update public.tasks set due_date = (select d from today_) - 2 where id = 'd6000000-0000-4000-8000-000000000021';
alter table public.tasks enable trigger boom;
select lives_ok($$ select jobs.rollover_overdue() $$, 'the roll-over survives one owner failing');
select results_eq(
  $$ select status, detail like 'Roll-over failed: %test failure%' from public.job_runs
     where job_name = 'rollover' and owner_id = '16000000-0000-4000-8000-000000000002' order by id desc limit 1 $$,
  $$ values ('failed', true) $$,
  'that owner gets a failed job_runs row with the error'
);
select is(
  (select due_date - (select d from today_) from public.tasks where id = 'd6000000-0000-4000-8000-000000000021'),
  -2,
  'and their tasks are left as they were'
);

select * from finish();
rollback;
