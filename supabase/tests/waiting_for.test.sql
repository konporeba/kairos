-- S-11 phase 1: waiting-for (migration 20261228090000). The owner's alone; a waiting task
-- always has a follow-up (3 days, or the due date when sooner, never before today); ending
-- waiting clears the follow-up and keeps the history; the roll-over and postponements skip
-- waiting tasks; the follow-up time is a setting.
begin;
create extension if not exists pgtap with schema extensions;
select plan(18);

insert into auth.users (id, aud, role, email) values
  ('19000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'wf-owner@example.com');

select ok(has_column_privilege('authenticated', 'public.tasks', 'waiting_for', 'UPDATE')
          and has_column_privilege('authenticated', 'public.tasks', 'follow_up_on', 'UPDATE')
          and has_column_privilege('authenticated', 'public.tasks', 'follow_up_count', 'UPDATE')
          and has_column_privilege('authenticated', 'public.tasks', 'followed_up_on', 'UPDATE'),
          'the owner may update the waiting fields');

-- Fixed "today" for the expectations: the owner's day (Europe/Warsaw without settings).
create temporary table d as select sync.owner_today('19000000-0000-4000-8000-000000000001') as today;
grant select on d to authenticated;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"19000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- Four tasks: waiting with no follow-up and no due date; waiting with a due date tomorrow;
-- waiting with a past due date; not waiting but a stray follow-up.
select public.apply_changes(jsonb_build_array(
  jsonb_build_object('id', 'c9000000-0000-4000-8000-000000000001', 'entity', 'task', 'row_id', 'e9000000-0000-4000-8000-000000000001',
    'edited_at', '2026-12-20T09:00:00Z', 'source', 'owner',
    'fields', jsonb_build_object('title', 'report', 'raw_input', 'report', 'captured_at', '2026-12-20T09:00:00Z', 'waiting_for', '  Anna  ')),
  jsonb_build_object('id', 'c9000000-0000-4000-8000-000000000002', 'entity', 'task', 'row_id', 'e9000000-0000-4000-8000-000000000002',
    'edited_at', '2026-12-20T09:00:00Z', 'source', 'owner',
    'fields', jsonb_build_object('title', 'budget', 'raw_input', 'budget', 'captured_at', '2026-12-20T09:00:00Z',
                                 'waiting_for', 'Ben', 'due_date', (select today + 1 from d))),
  jsonb_build_object('id', 'c9000000-0000-4000-8000-000000000003', 'entity', 'task', 'row_id', 'e9000000-0000-4000-8000-000000000003',
    'edited_at', '2026-12-20T09:00:00Z', 'source', 'owner',
    'fields', jsonb_build_object('title', 'invoice', 'raw_input', 'invoice', 'captured_at', '2026-12-20T09:00:00Z',
                                 'waiting_for', 'Cleo', 'due_date', (select today - 5 from d))),
  jsonb_build_object('id', 'c9000000-0000-4000-8000-000000000004', 'entity', 'task', 'row_id', 'e9000000-0000-4000-8000-000000000004',
    'edited_at', '2026-12-20T09:00:00Z', 'source', 'owner',
    'fields', jsonb_build_object('title', 'mine', 'raw_input', 'mine', 'captured_at', '2026-12-20T09:00:00Z',
                                 'waiting_for', '   ', 'follow_up_on', (select today from d), 'follow_up_count', -2))
));

select results_eq(
  $$ select waiting_for, follow_up_on from public.tasks where id = 'e9000000-0000-4000-8000-000000000001' $$,
  $$ select 'Anna'::text, today + 3 from d $$,
  'the name is trimmed; with no due date the follow-up is 3 days ahead');
select is((select follow_up_on from public.tasks where id = 'e9000000-0000-4000-8000-000000000002'),
          (select today + 1 from d), 'a sooner due date is the follow-up');
select is((select follow_up_on from public.tasks where id = 'e9000000-0000-4000-8000-000000000003'),
          (select today from d), 'a past due date gives today');
select results_eq(
  $$ select waiting_for, follow_up_on, follow_up_count from public.tasks where id = 'e9000000-0000-4000-8000-000000000004' $$,
  $$ values (null::text, null::date, 0) $$,
  'a blank name is not waiting: no follow-up, and an odd count is dropped');

-- An explicit follow-up wins over the default.
select public.apply_changes(jsonb_build_array(jsonb_build_object(
  'id', 'c9000000-0000-4000-8000-000000000005', 'entity', 'task', 'row_id', 'e9000000-0000-4000-8000-000000000001',
  'edited_at', '2026-12-20T10:00:00Z', 'source', 'owner',
  'fields', jsonb_build_object('follow_up_on', (select today + 7 from d), 'follow_up_count', 2, 'followed_up_on', (select today from d)))));
select results_eq(
  $$ select follow_up_on, follow_up_count, followed_up_on, field_source ->> 'follow_up_count' from public.tasks where id = 'e9000000-0000-4000-8000-000000000001' $$,
  $$ select today + 7, 2, today, 'owner'::text from d $$,
  'a follow-up records the count, the day and the next date');

-- Clearing the follow-up date of a waiting task gives the default back.
select public.apply_changes(jsonb_build_array(jsonb_build_object(
  'id', 'c9000000-0000-4000-8000-000000000006', 'entity', 'task', 'row_id', 'e9000000-0000-4000-8000-000000000001',
  'edited_at', '2026-12-20T10:30:00Z', 'source', 'owner', 'fields', jsonb_build_object('follow_up_on', null))));
select is((select follow_up_on from public.tasks where id = 'e9000000-0000-4000-8000-000000000001'),
          (select today + 3 from d), 'a waiting task never loses its follow-up');

-- Back to me: not waiting, no follow-up, history kept.
select public.apply_changes(jsonb_build_array(jsonb_build_object(
  'id', 'c9000000-0000-4000-8000-000000000007', 'entity', 'task', 'row_id', 'e9000000-0000-4000-8000-000000000001',
  'edited_at', '2026-12-20T11:00:00Z', 'source', 'owner', 'fields', jsonb_build_object('waiting_for', null))));
select results_eq(
  $$ select waiting_for, follow_up_on, follow_up_count, followed_up_on from public.tasks where id = 'e9000000-0000-4000-8000-000000000001' $$,
  $$ select null::text, null::date, 2, today from d $$,
  'ending waiting clears the follow-up and keeps the history');

-- An older change loses.
select public.apply_changes(jsonb_build_array(jsonb_build_object(
  'id', 'c9000000-0000-4000-8000-000000000008', 'entity', 'task', 'row_id', 'e9000000-0000-4000-8000-000000000001',
  'edited_at', '2026-12-20T10:45:00Z', 'source', 'owner', 'fields', jsonb_build_object('waiting_for', 'Anna'))));
select is((select waiting_for from public.tasks where id = 'e9000000-0000-4000-8000-000000000001'), null, 'an older change loses');

-- A long name is cut to 80.
select public.apply_changes(jsonb_build_array(jsonb_build_object(
  'id', 'c9000000-0000-4000-8000-000000000009', 'entity', 'task', 'row_id', 'e9000000-0000-4000-8000-000000000004',
  'edited_at', '2026-12-20T11:00:00Z', 'source', 'owner', 'fields', jsonb_build_object('waiting_for', repeat('x', 120)))));
select is((select length(waiting_for) from public.tasks where id = 'e9000000-0000-4000-8000-000000000004'), 80, 'a long name is cut to 80');

-- The AI may set none of them.
select throws_ok(
  $$ select public.apply_changes('[{"id": "c9000000-0000-4000-8000-000000000010", "entity": "task", "row_id": "e9000000-0000-4000-8000-000000000002",
       "edited_at": "2026-12-20T12:00:00Z", "source": "ai", "fields": {"waiting_for": "Dan"}}]'::jsonb) $$,
  '22023', null, 'the AI may not set waiting_for');
select throws_ok(
  $$ select public.apply_changes('[{"id": "c9000000-0000-4000-8000-000000000011", "entity": "task", "row_id": "e9000000-0000-4000-8000-000000000002",
       "edited_at": "2026-12-20T12:00:00Z", "source": "ai", "fields": {"follow_up_on": null}}]'::jsonb) $$,
  '22023', null, 'the AI may not set follow_up_on');
select throws_ok(
  $$ select public.apply_changes('[{"id": "c9000000-0000-4000-8000-000000000012", "entity": "task", "row_id": "e9000000-0000-4000-8000-000000000002",
       "edited_at": "2026-12-20T12:00:00Z", "source": "ai", "fields": {"follow_up_count": 1, "followed_up_on": null}}]'::jsonb) $$,
  '22023', null, 'the AI may not set the follow-up history');

-- Moving a waiting task's due date is not a postponement.
select public.apply_changes(jsonb_build_array(jsonb_build_object(
  'id', 'c9000000-0000-4000-8000-000000000013', 'entity', 'task', 'row_id', 'e9000000-0000-4000-8000-000000000002',
  'edited_at', '2026-12-20T12:00:00Z', 'source', 'owner', 'fields', jsonb_build_object('due_date', (select today + 5 from d)))));
select is((select count(*)::int from public.postponements where task_id = 'e9000000-0000-4000-8000-000000000002'), 0,
          'moving a waiting task''s due date adds no postponement');

-- The follow-up time is a setting.
select public.apply_changes('[{"id": "c9000000-0000-4000-8000-000000000014", "entity": "setting", "row_id": "19000000-0000-4000-8000-000000000001",
  "edited_at": "2026-12-20T12:00:00Z", "source": "owner", "fields": {"follow_up_time": "07:30"}}]'::jsonb);
select is((select follow_up_time from public.owner_settings where owner_id = '19000000-0000-4000-8000-000000000001'), time '07:30',
          'the owner sets the follow-up time');
select throws_ok(
  $$ select public.apply_changes('[{"id": "c9000000-0000-4000-8000-000000000015", "entity": "setting", "row_id": "19000000-0000-4000-8000-000000000001",
       "edited_at": "2026-12-20T13:00:00Z", "source": "owner", "fields": {"follow_up_time": "7pm"}}]'::jsonb) $$,
  '22023', null, 'a follow-up time must be HH:MM');

reset role;
select is(sync.owner_follow_up_time('19000000-0000-4000-8000-000000000001'), time '07:30', 'the job reads the owner''s follow-up time');

-- The roll-over leaves the overdue waiting task (Cleo, due 5 days ago) alone.
-- S-22: the roll-over moves to the next work day; every day is a work day here, so these
-- expectations (moved to today) hold on any weekday.
insert into public.owner_settings (owner_id, work_days) select u.id, '{1,2,3,4,5,6,7}' from auth.users u
on conflict (owner_id) do update set work_days = excluded.work_days;
select jobs.rollover_owner('19000000-0000-4000-8000-000000000001');
select is((select due_date from public.tasks where id = 'e9000000-0000-4000-8000-000000000003'),
          (select today - 5 from d), 'the roll-over skips a waiting task');

select * from finish();
rollback;
