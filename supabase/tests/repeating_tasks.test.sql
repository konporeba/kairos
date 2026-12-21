-- S-10 phase 3: repeating tasks (migration 20261226090000). Owner only; the rule goes with the
-- due date; a second live copy of the same task is skipped without blocking the batch; a copy
-- records no postponement; the roll-over still moves an overdue copy and keeps its rule.
begin;
create extension if not exists pgtap with schema extensions;
select plan(19);

insert into auth.users (id, aud, role, email) values
  ('1a000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'rp-owner@example.com');
create temp table today_ as select sync.owner_today('1a000000-0000-4000-8000-000000000001') as d;
grant select on today_ to authenticated;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1a000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

select public.apply_changes(jsonb_build_array(
  jsonb_build_object('id', 'cb000000-0000-4000-8000-000000000001', 'entity', 'task',
    'row_id', 'eb000000-0000-4000-8000-000000000001', 'edited_at', '2027-01-10T09:00:00Z', 'source', 'owner',
    'fields', jsonb_build_object('title', 'gym', 'raw_input', 'gym', 'captured_at', '2027-01-10T09:00:00Z',
      'due_date', (select d from today_), 'repeat_rule', E'DTSTART:20270111\nRRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TH',
      'repeat_from', 'due')),
  jsonb_build_object('id', 'cb000000-0000-4000-8000-000000000002', 'entity', 'task',
    'row_id', 'eb000000-0000-4000-8000-000000000002', 'edited_at', '2027-01-10T09:00:00Z', 'source', 'owner',
    'fields', jsonb_build_object('title', 'someday', 'raw_input', 'someday', 'captured_at', '2027-01-10T09:00:00Z',
      'repeat_rule', E'DTSTART:20270111\nRRULE:FREQ=DAILY;INTERVAL=1'))
));
select results_eq(
  $$ select repeat_rule, repeat_from, field_source ->> 'repeat_rule' from public.tasks order by id $$,
  $$ values (E'DTSTART:20270111\nRRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TH', 'due', 'owner'), (null, 'due', 'owner') $$,
  'the owner sets a repeat; a task with no due date does not repeat');

select throws_ok(
  $$ select public.apply_changes('[{"id": "cb000000-0000-4000-8000-000000000003", "entity": "task", "row_id": "eb000000-0000-4000-8000-000000000001",
       "edited_at": "2027-01-10T10:00:00Z", "source": "ai", "fields": {"repeat_rule": null}}]'::jsonb) $$,
  '22023', null, 'the AI may not set a repeat');
select throws_ok(
  $$ select public.apply_changes('[{"id": "cb000000-0000-4000-8000-000000000004", "entity": "task", "row_id": "eb000000-0000-4000-8000-000000000001",
       "edited_at": "2027-01-10T10:00:00Z", "source": "owner", "fields": {"repeat_from": "whenever"}}]'::jsonb) $$,
  '22023', null, 'repeat_from must be due or completion');
select throws_ok(
  $$ select public.apply_changes('[{"id": "cb000000-0000-4000-8000-000000000005", "entity": "task", "row_id": "eb000000-0000-4000-8000-000000000001",
       "edited_at": "2027-01-10T10:00:00Z", "source": "owner", "fields": {"repeat_rule": "every monday"}}]'::jsonb) $$,
  '22023', null, 'a repeat rule must look like one');

select public.apply_changes('[{"id": "cb000000-0000-4000-8000-000000000006", "entity": "task", "row_id": "eb000000-0000-4000-8000-000000000001",
  "edited_at": "2027-01-10T10:00:00Z", "source": "owner", "fields": {"repeat_from": "completion"}}]'::jsonb);
select is((select repeat_from from public.tasks where id = 'eb000000-0000-4000-8000-000000000001'), 'completion', 'the owner changes the mode');

select throws_ok(
  $$ update public.tasks set repeat_of = 'eb000000-0000-4000-8000-000000000002' where id = 'eb000000-0000-4000-8000-000000000001' $$,
  '42501', null, 'the device cannot change repeat_of directly');

-- Complete the task and send its next copy (with a subtask copy) in one batch, as the device does.
select public.apply_changes(jsonb_build_array(
  jsonb_build_object('id', 'cb000000-0000-4000-8000-000000000007', 'entity', 'task',
    'row_id', 'eb000000-0000-4000-8000-000000000001', 'edited_at', '2027-01-10T11:00:00Z', 'source', 'owner',
    'fields', jsonb_build_object('completed_at', '2027-01-10T11:00:00Z')),
  jsonb_build_object('id', 'cb000000-0000-4000-8000-000000000008', 'entity', 'task',
    'row_id', 'eb000000-0000-4000-8000-000000000011', 'edited_at', '2027-01-10T11:00:00Z', 'source', 'owner',
    'fields', jsonb_build_object('title', 'gym', 'raw_input', 'gym', 'captured_at', '2027-01-10T11:00:00Z',
      'due_date', (select d from today_) + 3, 'repeat_rule', E'DTSTART:20270111\nRRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TH',
      'repeat_of', 'eb000000-0000-4000-8000-000000000001'))
));
select is((select repeat_of from public.tasks where id = 'eb000000-0000-4000-8000-000000000011'),
  'eb000000-0000-4000-8000-000000000001'::uuid, 'the copy links to its original');
select is((select count(*)::int from public.postponements where task_id = 'eb000000-0000-4000-8000-000000000011'), 0,
  'a new copy records no postponement');
select isnt((select ai_sorted_at from public.tasks where id = 'eb000000-0000-4000-8000-000000000011'), null,
  'a copy is not sorted again as a new capture');
select is((select ai_sorted_at from public.tasks where id = 'eb000000-0000-4000-8000-000000000002'), null,
  'a new capture still waits for sorting');
select throws_ok(
  $$ select public.apply_changes('[{"id": "cb000000-0000-4000-8000-000000000016", "entity": "task", "row_id": "eb000000-0000-4000-8000-000000000099",
       "edited_at": "2027-01-10T10:00:00Z", "source": "owner", "fields": {"important": true}}]'::jsonb) $$,
  '22023', null, 'an owner change for a missing task is still refused');

-- Another device completed the same task offline and sends its own copy, plus an unrelated change.
select lives_ok($$ select public.apply_changes(jsonb_build_array(
  jsonb_build_object('id', 'cb000000-0000-4000-8000-000000000009', 'entity', 'task',
    'row_id', 'eb000000-0000-4000-8000-000000000021', 'edited_at', '2027-01-10T11:05:00Z', 'source', 'owner',
    'fields', jsonb_build_object('title', 'gym', 'raw_input', 'gym', 'captured_at', '2027-01-10T11:05:00Z',
      'due_date', (select d from today_) + 3, 'repeat_of', 'eb000000-0000-4000-8000-000000000001')),
  jsonb_build_object('id', 'cb000000-0000-4000-8000-000000000010', 'entity', 'task',
    'row_id', 'eb000000-0000-4000-8000-000000000002', 'edited_at', '2027-01-10T11:05:00Z', 'source', 'owner',
    'fields', jsonb_build_object('title', 'someday soon')),
  jsonb_build_object('id', 'cb000000-0000-4000-8000-000000000011', 'entity', 'task',
    'row_id', 'eb000000-0000-4000-8000-000000000021', 'edited_at', '2027-01-10T11:05:01Z', 'source', 'ai',
    'fields', jsonb_build_object('important', true))
)) $$, 'a duplicate copy (and its AI half) does not block the batch');
select is((select count(*)::int from public.tasks where id = 'eb000000-0000-4000-8000-000000000021'), 0, 'the duplicate copy is skipped');
select is((select title from public.tasks where id = 'eb000000-0000-4000-8000-000000000002'), 'someday soon', 'the rest of the batch applied');

select public.apply_changes('[{"id": "cb000000-0000-4000-8000-000000000012", "entity": "task", "row_id": "eb000000-0000-4000-8000-000000000011",
  "edited_at": "2027-01-10T12:00:00Z", "source": "owner", "fields": {"repeat_of": "eb000000-0000-4000-8000-000000000002"}}]'::jsonb);
select is((select repeat_of from public.tasks where id = 'eb000000-0000-4000-8000-000000000011'),
  'eb000000-0000-4000-8000-000000000001'::uuid, 'repeat_of never changes after insert');

-- Undo removed the copy: completing again may create a new one.
select public.apply_changes(jsonb_build_array(
  jsonb_build_object('id', 'cb000000-0000-4000-8000-000000000013', 'entity', 'task',
    'row_id', 'eb000000-0000-4000-8000-000000000011', 'edited_at', '2027-01-10T12:30:00Z', 'source', 'owner',
    'fields', jsonb_build_object('deleted_at', '2027-01-10T12:30:00Z')),
  jsonb_build_object('id', 'cb000000-0000-4000-8000-000000000014', 'entity', 'task',
    'row_id', 'eb000000-0000-4000-8000-000000000031', 'edited_at', '2027-01-10T12:31:00Z', 'source', 'owner',
    'fields', jsonb_build_object('title', 'gym', 'raw_input', 'gym', 'captured_at', '2027-01-10T12:31:00Z',
      'due_date', (select d from today_) - 2, 'repeat_rule', E'DTSTART:20270111\nRRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TH',
      'repeat_of', 'eb000000-0000-4000-8000-000000000001'))
));
select is((select count(*)::int from public.tasks where repeat_of = 'eb000000-0000-4000-8000-000000000001' and deleted_at is null), 1,
  'after Undo a new copy is accepted');

-- Clearing the due date clears the rule.
select public.apply_changes('[{"id": "cb000000-0000-4000-8000-000000000015", "entity": "task", "row_id": "eb000000-0000-4000-8000-000000000011",
  "edited_at": "2027-01-10T13:00:00Z", "source": "owner", "fields": {"due_date": null}}]'::jsonb);
select is((select repeat_rule from public.tasks where id = 'eb000000-0000-4000-8000-000000000011'), null, 'no due date, no repeat');

reset role;

-- The roll-over moves the overdue copy (31, due two days ago) and keeps its rule.
-- S-22: the roll-over moves to the next work day; every day is a work day here, so these
-- expectations (moved to today) hold on any weekday.
insert into public.owner_settings (owner_id, work_days) select u.id, '{1,2,3,4,5,6,7}' from auth.users u
on conflict (owner_id) do update set work_days = excluded.work_days;
select lives_ok($$ select jobs.rollover_overdue() $$, 'the roll-over runs');
select results_eq(
  $$ select t.due_date, t.repeat_rule, p.kind from public.tasks t join public.postponements p on p.task_id = t.id
     where t.id = 'eb000000-0000-4000-8000-000000000031' $$,
  $$ select (select d from today_), E'DTSTART:20270111\nRRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TH', 'auto'::text $$,
  'an overdue copy rolls over as a postponement and keeps its rule');

select * from finish();
rollback;
