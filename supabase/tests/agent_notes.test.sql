-- S-15 phase 4: AI tools and the chat edit notes through public.apply_agent_changes (migration
-- 20270117110000_agent_notes.sql): create and update with notes, logged in ai_changes with
-- before/after; the replaced text kept as an 'ai' note version (once); Undo (the device's owner
-- edit back to the logged "before") restores the old text and keeps the AI's; over-long notes
-- refused.
begin;
create extension if not exists pgtap with schema extensions;
select plan(10);

insert into auth.users (id, aud, role, email) values
  ('15400000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'an-owner@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"15400000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select public.apply_changes(jsonb_build_array(jsonb_build_object(
  'id', gen_random_uuid(), 'entity', 'task', 'row_id', 'e1540000-0000-4000-8000-000000000001',
  'edited_at', '2027-01-17T09:00:00Z', 'source', 'owner',
  'fields', jsonb_build_object('title', 'Pay the invoice', 'raw_input', 'Pay the invoice',
    'captured_at', '2027-01-17T09:00:00Z', 'notes', 'Account 12 3456'))));
reset role;

create function pg_temp.agent(p_changes jsonb) returns jsonb language sql as $$
  select public.apply_agent_changes('15400000-0000-4000-8000-000000000001', 'kairos-chat', 'Kairos chat', p_changes)
$$;

select pg_temp.agent('[{"op": "update", "task_id": "e1540000-0000-4000-8000-000000000001",
  "fields": {"notes": "Account 12 3456\nBring the invoice"}}]');
select is((select notes from public.tasks where id = 'e1540000-0000-4000-8000-000000000001'),
  E'Account 12 3456\nBring the invoice', 'an AI tool updates the notes');
select results_eq(
  $$ select before #>> '{}', after #>> '{}', client_name from public.ai_changes
     where row_id = 'e1540000-0000-4000-8000-000000000001' and field = 'notes' $$,
  $$ values ('Account 12 3456'::text, E'Account 12 3456\nBring the invoice'::text, 'Kairos chat'::text) $$,
  'the change is logged with before and after, under the tool''s name'
);
select results_eq(
  $$ select source, notes from public.task_note_versions where task_id = 'e1540000-0000-4000-8000-000000000001' $$,
  $$ values ('ai'::text, 'Account 12 3456'::text) $$,
  'the replaced text is kept once, as an AI version'
);

select pg_temp.agent('[{"op": "update", "task_id": "e1540000-0000-4000-8000-000000000001",
  "fields": {"notes": "Account 12 3456\nBring the invoice"}}]');
select is((select count(*)::int from public.ai_changes where row_id = 'e1540000-0000-4000-8000-000000000001' and field = 'notes'), 1,
  'the same text again logs nothing');

-- Undo, as the device does it: an owner edit back to the logged "before".
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"15400000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select public.apply_changes(jsonb_build_array(jsonb_build_object(
  'id', gen_random_uuid(), 'entity', 'task', 'row_id', 'e1540000-0000-4000-8000-000000000001',
  'edited_at', '2027-01-18T09:00:00Z', 'source', 'owner',
  'fields', jsonb_build_object('notes', (select before from public.ai_changes
    where row_id = 'e1540000-0000-4000-8000-000000000001' and field = 'notes')))));
select is((select notes from public.tasks where id = 'e1540000-0000-4000-8000-000000000001'), 'Account 12 3456',
  'Undo restores the old notes');
select is(
  (select source || ':' || notes from public.task_note_versions
   where task_id = 'e1540000-0000-4000-8000-000000000001' order by created_at desc limit 1),
  E'replaced:Account 12 3456\nBring the invoice',
  'and the AI''s text is kept as an earlier version'
);
reset role;

-- Create with notes.
select pg_temp.agent('[{"op": "create", "task_id": "e1540000-0000-4000-8000-000000000002",
  "fields": {"title": "Call the bank", "notes": "Ask about the fee"}}]');
select is((select notes from public.tasks where id = 'e1540000-0000-4000-8000-000000000002'), 'Ask about the fee',
  'an AI tool may create a task with notes');
select is_empty($$ select 1 from public.task_note_versions where task_id = 'e1540000-0000-4000-8000-000000000002' $$,
  'a create replaces nothing, so keeps no version');

select throws_ok(
  format($$ select pg_temp.agent(%L) $$, jsonb_build_array(jsonb_build_object(
    'op', 'update', 'task_id', 'e1540000-0000-4000-8000-000000000001', 'fields', jsonb_build_object('notes', repeat('x', 20001))))),
  '22023', 'notes are at most 20000 characters', 'over-long notes are refused'
);
select throws_ok(
  $$ select pg_temp.agent('[{"op": "update", "task_id": "e1540000-0000-4000-8000-000000000001", "fields": {"notes": 5}}]') $$,
  '22023', 'notes must be text', 'notes are text'
);

select * from finish();
rollback;
