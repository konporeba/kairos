-- S-11 review F4 (migration 20261228120000): ending waiting and moving an overdue due date to
-- today in the same owner change adds no postponement; an ordinary task's move still does.
begin;
create extension if not exists pgtap with schema extensions;
select plan(3);

insert into auth.users (id, aud, role, email) values
  ('19100000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'wb-owner@example.com');

create temporary table d as select sync.owner_today('19100000-0000-4000-8000-000000000001') as today;
grant select on d to authenticated;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"19100000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- Two overdue tasks (due 5 days ago): one waiting for Anna, one not.
select public.apply_changes(jsonb_build_array(
  jsonb_build_object('id', 'c9100000-0000-4000-8000-000000000001', 'entity', 'task', 'row_id', 'e9100000-0000-4000-8000-000000000001',
    'edited_at', '2026-12-20T09:00:00Z', 'source', 'owner',
    'fields', jsonb_build_object('title', 'budget', 'raw_input', 'budget', 'captured_at', '2026-12-20T09:00:00Z',
      'due_date', (select today - 5 from d), 'waiting_for', 'Anna')),
  jsonb_build_object('id', 'c9100000-0000-4000-8000-000000000002', 'entity', 'task', 'row_id', 'e9100000-0000-4000-8000-000000000002',
    'edited_at', '2026-12-20T09:00:00Z', 'source', 'owner',
    'fields', jsonb_build_object('title', 'mine', 'raw_input', 'mine', 'captured_at', '2026-12-20T09:00:00Z',
      'due_date', (select today - 5 from d)))));

-- "Back to me": the person cleared and the due date moved to today, in one change.
select public.apply_changes(jsonb_build_array(jsonb_build_object(
  'id', 'c9100000-0000-4000-8000-000000000003', 'entity', 'task', 'row_id', 'e9100000-0000-4000-8000-000000000001',
  'edited_at', '2026-12-20T10:00:00Z', 'source', 'owner',
  'fields', jsonb_build_object('waiting_for', null, 'due_date', (select today from d)))));
select is((select (waiting_for, due_date)::text from public.tasks where id = 'e9100000-0000-4000-8000-000000000001'),
          (select (null::text, today)::text from d), 'Back to me clears the person and moves the date to today');
select is((select count(*)::int from public.postponements where task_id = 'e9100000-0000-4000-8000-000000000001'), 0,
          'ending waiting with a move to today adds no postponement');

-- The same move on a task that was not waiting is the owner's postponement.
select public.apply_changes(jsonb_build_array(jsonb_build_object(
  'id', 'c9100000-0000-4000-8000-000000000004', 'entity', 'task', 'row_id', 'e9100000-0000-4000-8000-000000000002',
  'edited_at', '2026-12-20T10:00:00Z', 'source', 'owner', 'fields', jsonb_build_object('due_date', (select today from d)))));
select is((select count(*)::int from public.postponements where task_id = 'e9100000-0000-4000-8000-000000000002'), 1,
          'an ordinary task''s move is still a postponement');

select * from finish();
rollback;
