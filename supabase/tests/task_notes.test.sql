-- S-15 phase 1: notes on a task (migration 20270117090000_task_notes.sql). Notes merge like any
-- field (later edit wins); the text a winning edit replaces, or a losing edit's own text, is kept
-- in task_note_versions (newest 20, no empties or repeats); the owner reads them, never writes;
-- tool tokens are refused; both server searches match note words.
begin;
create extension if not exists pgtap with schema extensions;
select plan(26);

insert into auth.users (id, aud, role, email) values
  ('15100000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'notes-owner@example.com'),
  ('15100000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'notes-other@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"15100000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- An owner change through the device's sync path, stamped `at`.
create function pg_temp.change(p_task uuid, p_at timestamptz, p_fields jsonb) returns jsonb language sql as $$
  select public.apply_changes(jsonb_build_array(jsonb_build_object(
    'entity', 'task', 'row_id', p_task, 'edited_at', p_at, 'source', 'owner', 'fields', p_fields)))
$$;
create function pg_temp.notes(p_task uuid) returns text language sql as $$
  select notes from public.tasks where id = p_task
$$;
create function pg_temp.versions(p_task uuid) returns setof text language sql as $$
  select source || ':' || notes from public.task_note_versions where task_id = p_task order by created_at desc, id desc
$$;

-- --- Round trip and limit ---------------------------------------------------------------------

select pg_temp.change('e1510000-0000-4000-8000-000000000001', '2027-01-17 09:00+00',
  '{"title": "Call the plumber", "raw_input": "Call the plumber", "captured_at": "2027-01-17T09:00:00Z"}');
select is(pg_temp.notes('e1510000-0000-4000-8000-000000000001'), '', 'a new task has empty notes');

select pg_temp.change('e1510000-0000-4000-8000-000000000001', '2027-01-17 09:01+00',
  '{"notes": "Ask about the boiler\nhttps://example.com/boiler"}');
select is(pg_temp.notes('e1510000-0000-4000-8000-000000000001'), E'Ask about the boiler\nhttps://example.com/boiler', 'notes are saved as sent');
select is_empty($$ select pg_temp.versions('e1510000-0000-4000-8000-000000000001') $$, 'replacing empty notes keeps no version');

select pg_temp.change('e1510000-0000-4000-8000-000000000002', '2027-01-17 09:00+00',
  '{"title": "Write it up", "raw_input": "Write it up", "captured_at": "2027-01-17T09:00:00Z", "notes": "Draft first"}');
select is(pg_temp.notes('e1510000-0000-4000-8000-000000000002'), 'Draft first', 'notes may come with the capture');

select lives_ok(
  format($$ select pg_temp.change('e1510000-0000-4000-8000-000000000002', '2027-01-17 09:01+00', %L) $$,
         jsonb_build_object('notes', repeat('a', 20000))),
  '20,000 characters are allowed'
);
select throws_ok(
  format($$ select pg_temp.change('e1510000-0000-4000-8000-000000000002', '2027-01-17 09:02+00', %L) $$,
         jsonb_build_object('notes', repeat('a', 20001))),
  '22023', 'notes are at most 20000 characters', 'more is refused'
);
select throws_ok(
  $$ update public.tasks set notes = repeat('b', 20001) where id = 'e1510000-0000-4000-8000-000000000002' $$,
  '23514', null, 'the column refuses it too'
);
select throws_ok(
  $$ select pg_temp.change('e1510000-0000-4000-8000-000000000002', '2027-01-17 09:03+00', '{"notes": 5}') $$,
  '22023', 'notes must be text', 'notes are text'
);

-- --- History: winning and losing edits ------------------------------------------------------------

select pg_temp.change('e1510000-0000-4000-8000-000000000001', '2027-01-17 10:00+00', '{"notes": "Boiler: Tuesday"}');
select is(pg_temp.notes('e1510000-0000-4000-8000-000000000001'), 'Boiler: Tuesday', 'the later edit wins');
select results_eq(
  $$ select pg_temp.versions('e1510000-0000-4000-8000-000000000001') $$,
  $$ values (E'replaced:Ask about the boiler\nhttps://example.com/boiler') $$,
  'the winning edit keeps the text it replaced'
);

-- A stale offline edit from another device arrives later, stamped earlier.
select pg_temp.change('e1510000-0000-4000-8000-000000000001', '2027-01-17 09:30+00', '{"notes": "Boiler: Monday (offline)"}');
select is(pg_temp.notes('e1510000-0000-4000-8000-000000000001'), 'Boiler: Tuesday', 'the stale edit loses');
select is(
  (select source || ':' || notes from public.task_note_versions
   where task_id = 'e1510000-0000-4000-8000-000000000001' order by created_at desc limit 1),
  'lost_edit:Boiler: Monday (offline)',
  'and its text is kept as a lost edit'
);

select pg_temp.change('e1510000-0000-4000-8000-000000000001', '2027-01-17 09:31+00', '{"notes": "Boiler: Monday (offline)"}');
select is(
  (select count(*)::int from public.task_note_versions where task_id = 'e1510000-0000-4000-8000-000000000001'), 2,
  'the same lost text again is not kept twice'
);
select pg_temp.change('e1510000-0000-4000-8000-000000000001', '2027-01-17 10:00+00', '{"notes": "Boiler: Tuesday"}');
select is(
  (select count(*)::int from public.task_note_versions where task_id = 'e1510000-0000-4000-8000-000000000001'), 2,
  'a replay of the stored text keeps nothing'
);
select pg_temp.change('e1510000-0000-4000-8000-000000000001', '2027-01-17 09:40+00', '{"notes": ""}');
select is(
  (select count(*)::int from public.task_note_versions where task_id = 'e1510000-0000-4000-8000-000000000001'), 2,
  'a losing empty text is not kept'
);

-- Restoring a version is an ordinary owner edit: the current text is kept too.
select pg_temp.change('e1510000-0000-4000-8000-000000000001', '2027-01-17 11:00+00',
  jsonb_build_object('notes', (select notes from public.task_note_versions
                               where task_id = 'e1510000-0000-4000-8000-000000000001' and source = 'lost_edit')));
select is(pg_temp.notes('e1510000-0000-4000-8000-000000000001'), 'Boiler: Monday (offline)', 'restoring a version sets the notes');
select is(
  (select source || ':' || notes from public.task_note_versions
   where task_id = 'e1510000-0000-4000-8000-000000000001' order by created_at desc limit 1),
  'replaced:Boiler: Tuesday',
  'and keeps the text it replaced'
);

-- Newest 20 per task.
select pg_temp.change('e1510000-0000-4000-8000-000000000003', '2027-01-17 09:00+00',
  '{"title": "Many edits", "raw_input": "Many edits", "captured_at": "2027-01-17T09:00:00Z"}');
select pg_temp.change('e1510000-0000-4000-8000-000000000003', '2027-01-17 10:00+00'::timestamptz + n * interval '1 minute',
  jsonb_build_object('notes', 'Edit ' || n))
from generate_series(1, 25) as n;
select is(
  (select count(*)::int from public.task_note_versions where task_id = 'e1510000-0000-4000-8000-000000000003'), 20,
  'at most 20 versions are kept per task'
);
select is(
  (select min(substr(notes, 6)::int) || '-' || max(substr(notes, 6)::int) from public.task_note_versions
   where task_id = 'e1510000-0000-4000-8000-000000000003'),
  '5-24',
  'the newest ones'
);

-- --- Access -----------------------------------------------------------------------------------------

select throws_ok(
  $$ insert into public.task_note_versions (task_id, notes, source) values ('e1510000-0000-4000-8000-000000000001', 'x', 'replaced') $$,
  '42501', null, 'the owner cannot write versions directly'
);

select set_config('request.jwt.claims', '{"sub":"15100000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select is_empty($$ select 1 from public.task_note_versions $$, 'another user sees no versions');
select throws_ok(
  $$ select sync.save_note_version('e1510000-0000-4000-8000-000000000001', 'planted', 'replaced') $$,
  '42501', 'not your task', 'nor keeps a version on the owner''s task'
);

select set_config('request.jwt.claims',
  '{"sub":"15100000-0000-4000-8000-000000000001","role":"authenticated","client_id":"tool-1"}', true);
select is_empty($$ select 1 from public.task_note_versions $$, 'a tool token sees no versions');

-- --- Search -------------------------------------------------------------------------------------------

select set_config('request.jwt.claims', '{"sub":"15100000-0000-4000-8000-000000000001","role":"authenticated"}', true);
update public.tasks set completed_at = now() - interval '10 days' where id = 'e1510000-0000-4000-8000-000000000001';
select results_eq(
  $$ select id from public.search_completed_tasks('kocioł monday') $$,
  $$ select id from public.tasks where false $$,
  'every word is needed'
);
reset role;
select results_eq(
  $$ select id from public.agent_search_tasks('15100000-0000-4000-8000-000000000001', 'boiler mond', true) $$,
  $$ values ('e1510000-0000-4000-8000-000000000001'::uuid) $$,
  'the AI tools'' search matches note words'
);
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"15100000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select results_eq(
  $$ select id from public.search_completed_tasks('boiler mond') $$,
  $$ values ('e1510000-0000-4000-8000-000000000001'::uuid) $$,
  'completed-task search matches note words'
);

select * from finish();
rollback;
