-- S-18 phase 1: the AI tools' write path (migration 20270113090000). A tool acts as the owner:
-- its edits beat what the owner set and are logged with before/after under one batch per call;
-- unchanged values log nothing; at most 50 tasks per call; creates belong to the owner and are
-- left for the AI sort; a repeating task's next copy is made once; a delete takes the live
-- subtasks with it; moving a due date later counts as the owner's postponement; another owner's
-- task, list or tag is refused; only the service role may call it.
begin;
create extension if not exists pgtap with schema extensions;
select plan(33);

insert into auth.users (id, aud, role, email) values
  ('1b000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'ag-owner@example.com'),
  ('1b000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'ag-other@example.com');

-- The owner's data, as the device writes it.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1b000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select public.apply_changes(jsonb_build_array(
  jsonb_build_object('id', 'c1000000-0000-4000-8000-000000000001', 'entity', 'list',
    'row_id', 'a1000000-0000-4000-8000-000000000001', 'edited_at', '2027-01-10T08:00:00Z', 'source', 'owner',
    'fields', jsonb_build_object('name', 'Home')),
  jsonb_build_object('id', 'c1000000-0000-4000-8000-000000000002', 'entity', 'task',
    'row_id', 'e1000000-0000-4000-8000-000000000001', 'edited_at', '2027-01-10T09:00:00Z', 'source', 'owner',
    'fields', jsonb_build_object('title', 'pay rent', 'raw_input', 'pay rent', 'captured_at', '2027-01-10T09:00:00Z',
      'due_date', '2027-01-12')),
  jsonb_build_object('id', 'c1000000-0000-4000-8000-000000000003', 'entity', 'task',
    'row_id', 'e1000000-0000-4000-8000-000000000002', 'edited_at', '2027-01-10T09:00:00Z', 'source', 'owner',
    'fields', jsonb_build_object('title', 'gym', 'raw_input', 'gym', 'captured_at', '2027-01-10T09:00:00Z',
      'due_date', '2027-01-11', 'repeat_rule', E'DTSTART:20270111\nRRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO')),
  jsonb_build_object('id', 'c1000000-0000-4000-8000-000000000004', 'entity', 'task',
    'row_id', 'e1000000-0000-4000-8000-000000000003', 'edited_at', '2027-01-10T09:00:00Z', 'source', 'owner',
    'fields', jsonb_build_object('title', 'move flat', 'raw_input', 'move flat', 'captured_at', '2027-01-10T09:00:00Z')),
  jsonb_build_object('id', 'c1000000-0000-4000-8000-000000000005', 'entity', 'task',
    'row_id', 'e1000000-0000-4000-8000-000000000004', 'edited_at', '2027-01-10T09:00:00Z', 'source', 'owner',
    'fields', jsonb_build_object('title', 'pack boxes', 'raw_input', 'pack boxes', 'captured_at', '2027-01-10T09:00:00Z',
      'parent_id', 'e1000000-0000-4000-8000-000000000003'))
));
select throws_ok(
  $$ select public.apply_agent_changes('1b000000-0000-4000-8000-000000000001', 'client-1', 'Claude Code',
       '[{"op": "update", "task_id": "e1000000-0000-4000-8000-000000000001", "fields": {"title": "x"}}]') $$,
  '42501', null, 'the owner''s own session cannot call the agent write path');
reset role;

-- Another owner's list.
insert into public.lists (id, owner_id, name, field_edited_at, field_source)
values ('a1000000-0000-4000-8000-000000000009', '1b000000-0000-4000-8000-000000000002', 'Theirs', '{}', '{}');

set local role service_role;

-- 1. An update beats the owner's date and is logged with before/after.
create temp table r1 as select public.apply_agent_changes('1b000000-0000-4000-8000-000000000001', 'client-1', 'Claude Code',
  '[{"op": "update", "task_id": "e1000000-0000-4000-8000-000000000001", "fields": {"due_date": "2027-01-15", "list_id": "a1000000-0000-4000-8000-000000000001"}}]') as r;
select is((select due_date from public.tasks where id = 'e1000000-0000-4000-8000-000000000001'), '2027-01-15'::date,
  'a tool moves a date the owner set by hand');
select is((select field_source ->> 'due_date' from public.tasks where id = 'e1000000-0000-4000-8000-000000000001'), 'owner',
  'the tool''s edit counts as the owner''s');
select results_eq(
  $$ select field, before, after, kind, status, model, client_id, client_name from public.ai_changes
     where batch_id = ((select r from r1) ->> 'batch_id')::uuid order by field $$,
  $$ values ('due_date', '"2027-01-12"'::jsonb, '"2027-01-15"'::jsonb, 'applied', 'active', 'agent', 'client-1', 'Claude Code'),
            ('list_id', 'null'::jsonb, '"a1000000-0000-4000-8000-000000000001"'::jsonb, 'applied', 'active', 'agent', 'client-1', 'Claude Code') $$,
  'each changed field is logged with before and after under one batch');
select is((select (r ->> 'changes')::int from r1), 2, 'the result counts the logged changes');
select is((select count(*)::int from public.postponements where task_id = 'e1000000-0000-4000-8000-000000000001' and kind = 'owner'), 1,
  'moving the due date later counts as the owner''s postponement');
select is((select last_used_at is not null from public.agent_clients where client_id = 'client-1'), true,
  'the tool''s last use is recorded');

-- 2. The same value again logs nothing.
create temp table r2 as select public.apply_agent_changes('1b000000-0000-4000-8000-000000000001', 'client-1', 'Claude Code',
  '[{"op": "update", "task_id": "e1000000-0000-4000-8000-000000000001", "fields": {"due_date": "2027-01-15"}}]') as r;
select is((select (r ->> 'changes')::int from r2), 0, 'an unchanged value logs nothing');
select is((select r -> 'skipped' -> 0 ->> 'reason' from r2), 'nothing changed', 'and is reported as skipped');

-- 3. Refusals roll the whole call back.
select throws_ok(
  $$ select public.apply_agent_changes('1b000000-0000-4000-8000-000000000001', 'client-1', 'Claude Code',
       (select jsonb_agg(jsonb_build_object('op', 'create', 'task_id', gen_random_uuid(), 'fields', jsonb_build_object('title', 't' || i)))
        from generate_series(1, 51) i)) $$,
  '22023', null, 'more than 50 tasks in one call is refused');
select is((select count(*)::int from public.tasks where title like 't%' and title ~ '^t[0-9]+$'), 0, 'and nothing of it is saved');
select throws_ok(
  $$ select public.apply_agent_changes('1b000000-0000-4000-8000-000000000001', 'client-1', 'Claude Code',
       '[{"op": "update", "task_id": "e1000000-0000-4000-8000-000000000001", "fields": {"title": "rent paid?"}},
         {"op": "update", "task_id": "e1000000-0000-4000-8000-000000000001", "fields": {"list_id": "a1000000-0000-4000-8000-000000000009"}}]') $$,
  '22023', null, 'another owner''s list is refused');
select is((select title from public.tasks where id = 'e1000000-0000-4000-8000-000000000001'), 'pay rent',
  'a refused call changes nothing, not even its earlier changes');
select throws_ok(
  $$ select public.apply_agent_changes('1b000000-0000-4000-8000-000000000002', 'client-1', 'Claude Code',
       '[{"op": "complete", "task_id": "e1000000-0000-4000-8000-000000000001"}]') $$,
  'P0002', null, 'another owner''s task is refused');
select throws_ok(
  $$ select public.apply_agent_changes('1b000000-0000-4000-8000-000000000001', 'client-1', 'Claude Code',
       '[{"op": "update", "task_id": "e1000000-0000-4000-8000-000000000001", "fields": {"captured_at": "2027-01-01T00:00:00Z"}}]') $$,
  '22023', null, 'server bookkeeping fields are refused');
select throws_ok(
  $$ select public.apply_agent_changes('1b000000-0000-4000-8000-000000000001', 'client-1', 'Claude Code',
       '[{"op": "update", "task_id": "e1000000-0000-4000-8000-000000000001", "fields": {"tag_ids": ["a1000000-0000-4000-8000-000000000001"]}}]') $$,
  '22023', null, 'a tag that is not one of the owner''s is refused');

-- 4. Create: the owner's, logged, left for the AI sort.
create temp table r4 as select public.apply_agent_changes('1b000000-0000-4000-8000-000000000001', 'client-1', 'Claude Code',
  '[{"op": "create", "task_id": "e1000000-0000-4000-8000-000000000010", "fields": {"title": "  call the plumber ", "due_date": "2027-01-13"}}]') as r;
select results_eq(
  $$ select owner_id, title, raw_input, due_date, ai_sorted_at is null, field_source ->> 'title' from public.tasks
     where id = 'e1000000-0000-4000-8000-000000000010' $$,
  $$ values ('1b000000-0000-4000-8000-000000000001'::uuid, 'call the plumber', 'call the plumber', '2027-01-13'::date, true, 'owner') $$,
  'a created task is the owner''s, trimmed, and waits for the AI sort');
select results_eq(
  $$ select field, kind, after ->> 'title' from public.ai_changes where row_id = 'e1000000-0000-4000-8000-000000000010' $$,
  $$ values ('created', 'applied', 'call the plumber') $$,
  'a created task gets one created row');
select throws_ok(
  $$ select public.apply_agent_changes('1b000000-0000-4000-8000-000000000001', 'client-1', 'Claude Code',
       '[{"op": "create", "task_id": "e1000000-0000-4000-8000-000000000011", "fields": {"title": "  "}}]') $$,
  '22023', null, 'a new task needs a title');

-- 5. Complete a repeating task with its next copy; a second copy is skipped.
create temp table r5 as select public.apply_agent_changes('1b000000-0000-4000-8000-000000000001', 'client-1', 'Claude Code',
  '[{"op": "complete", "task_id": "e1000000-0000-4000-8000-000000000002",
     "repeat_copy": {"task_id": "e1000000-0000-4000-8000-000000000020",
       "fields": {"title": "gym", "raw_input": "gym", "due_date": "2027-01-18",
                  "repeat_rule": "DTSTART:20270111\nRRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO", "repeat_from": "due"},
       "ai_fields": {"important": true}}}]') as r;
select isnt((select completed_at from public.tasks where id = 'e1000000-0000-4000-8000-000000000002'), null, 'the task is completed');
select results_eq(
  $$ select repeat_of, due_date, important, field_source ->> 'important', field_source ->> 'due_date' from public.tasks
     where id = 'e1000000-0000-4000-8000-000000000020' $$,
  $$ values ('e1000000-0000-4000-8000-000000000002'::uuid, '2027-01-18'::date, true, 'ai', 'owner') $$,
  'the next copy is made, its AI half kept as the AI''s');
select results_eq(
  $$ select field from public.ai_changes where batch_id = ((select r from r5) ->> 'batch_id')::uuid order by field $$,
  $$ values ('completed_at'), ('created') $$,
  'the completion and the copy are logged in the same batch');
reset role;
update public.tasks set completed_at = null where id = 'e1000000-0000-4000-8000-000000000002';
set local role service_role;
select lives_ok(
  $$ select public.apply_agent_changes('1b000000-0000-4000-8000-000000000001', 'client-1', 'Claude Code',
       '[{"op": "complete", "task_id": "e1000000-0000-4000-8000-000000000002",
          "repeat_copy": {"task_id": "e1000000-0000-4000-8000-000000000021", "fields": {"title": "gym", "raw_input": "gym", "due_date": "2027-01-18"}}}]') $$,
  'a second copy of the same task does not fail the call');
select is((select count(*)::int from public.tasks where repeat_of = 'e1000000-0000-4000-8000-000000000002'), 1,
  'and only one live copy exists');

-- Completing a task stops its running timer, capped at 4 hours.
reset role;
-- Its title was last stamped by a device whose clock ran a day ahead.
insert into public.tasks (id, owner_id, title, raw_input, captured_at, field_edited_at, field_source) values
  ('e1000000-0000-4000-8000-000000000030', '1b000000-0000-4000-8000-000000000001', 'write report', 'write report', now() - interval '1 day',
   jsonb_build_object('title', now() + interval '1 day'), '{"title": "owner"}');
insert into public.time_entries (id, owner_id, task_id, kind, started_at) values
  ('d1000000-0000-4000-8000-000000000001', '1b000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000030',
   'timer', now() - interval '10 hours');
set local role service_role;
select public.apply_agent_changes('1b000000-0000-4000-8000-000000000001', 'client-1', 'Claude Code',
  '[{"op": "complete", "task_id": "e1000000-0000-4000-8000-000000000030"}]');
select is((select ended_at - started_at from public.time_entries where id = 'd1000000-0000-4000-8000-000000000001'),
  interval '240 minutes', 'completing stops the running timer, capped at 4 hours');
select ok((select completed_at < now() + interval '1 hour' from public.tasks where id = 'e1000000-0000-4000-8000-000000000030'),
  'the completion time is the server''s, even after a device clock ran ahead');

-- Subtasks stay one level deep, so no task can hide under a loop or a grandparent.
select throws_ok(
  $$ select public.apply_agent_changes('1b000000-0000-4000-8000-000000000001', 'client-1', 'Claude Code',
       '[{"op": "update", "task_id": "e1000000-0000-4000-8000-000000000001", "fields": {"parent_id": "e1000000-0000-4000-8000-000000000004"}}]') $$,
  '22023', null, 'a subtask cannot be given subtasks');
select throws_ok(
  $$ select public.apply_agent_changes('1b000000-0000-4000-8000-000000000001', 'client-1', 'Claude Code',
       '[{"op": "update", "task_id": "e1000000-0000-4000-8000-000000000003", "fields": {"parent_id": "e1000000-0000-4000-8000-000000000001"}}]') $$,
  '22023', null, 'a task with subtasks cannot become a subtask');

-- 6. Delete takes the live subtasks; each is logged.
create temp table r6 as select public.apply_agent_changes('1b000000-0000-4000-8000-000000000001', 'client-1', 'Claude Code',
  '[{"op": "delete", "task_id": "e1000000-0000-4000-8000-000000000003"},
    {"op": "delete", "task_id": "e1000000-0000-4000-8000-000000000004"}]') as r;
select is((select r -> 'skipped' -> 0 ->> 'reason' from r6), 'deleted with its parent',
  'naming the subtask too does not fail the call');
select is((select count(*)::int from public.tasks where id in ('e1000000-0000-4000-8000-000000000003', 'e1000000-0000-4000-8000-000000000004') and deleted_at is not null), 2,
  'a delete takes its live subtasks with it');
select results_eq(
  $$ select row_id, field, before from public.ai_changes where batch_id = ((select r from r6) ->> 'batch_id')::uuid order by row_id $$,
  $$ values ('e1000000-0000-4000-8000-000000000003'::uuid, 'deleted_at', 'null'::jsonb),
            ('e1000000-0000-4000-8000-000000000004'::uuid, 'deleted_at', 'null'::jsonb) $$,
  'each deleted task is logged, so Undo can bring it back');
select throws_ok(
  $$ select public.apply_agent_changes('1b000000-0000-4000-8000-000000000001', 'client-1', 'Claude Code',
       '[{"op": "update", "task_id": "e1000000-0000-4000-8000-000000000003", "fields": {"title": "y"}}]') $$,
  'P0002', null, 'a deleted task cannot be changed');

-- A failed name lookup (no name sent) keeps the name the tool was stored under.
create temp table r7 as select public.apply_agent_changes('1b000000-0000-4000-8000-000000000001', 'client-1', null,
  '[{"op": "update", "task_id": "e1000000-0000-4000-8000-000000000001", "fields": {"title": "pay rent today"}}]') as r;
select is((select client_name from public.ai_changes where batch_id = ((select r from r7) ->> 'batch_id')::uuid),
  'Claude Code', 'a write without a name keeps the stored tool name');

select * from finish();
rollback;
