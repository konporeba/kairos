-- S-16 phase 2 (migration 20270122090000): merging a suggested duplicate, and undoing it.
begin;
create extension if not exists pgtap with schema extensions;
select plan(30);

insert into auth.users (id, aud, role, email) values
  ('16100000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'merge-tasks@example.com'),
  ('16100000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'merge-tasks-other@example.com');

-- K (kept, captured first) and M (merged): K has a list, importance, notes and one checklist item
-- the owner set; M has its own of those plus a due date and time, urgency, waiting-for, a repeat
-- of K's checklist item, a new one, subtasks, attachments and logged time.
insert into public.tasks (id, owner_id, title, raw_input, captured_at, list_id, important, notes, checklist, field_source, field_edited_at) values
  ('e1610000-0000-4000-8000-000000000001', '16100000-0000-4000-8000-000000000001', 'Call Anna re the offer', 'Call Anna re the offer',
   now() - interval '2 days', 'a1610000-0000-4000-8000-000000000001', true, 'Prices in the PDF',
   '[{"id":"c1","text":"Check prices","done":false}]',
   '{"list_id":"owner","important":"owner","notes":"owner"}',
   jsonb_build_object('list_id', now() - interval '2 days', 'important', now() - interval '2 days', 'notes', now() - interval '2 days'));
insert into public.tasks (id, owner_id, title, raw_input, captured_at, list_id, important, urgent, due_date, due_time,
                          waiting_for, follow_up_on, notes, checklist, has_time) values
  ('e1610000-0000-4000-8000-000000000002', '16100000-0000-4000-8000-000000000001', 'call Anna about the offer', 'call Anna about the offer',
   now() - interval '1 hour', 'a1610000-0000-4000-8000-000000000002', false, true, '2027-01-10', '09:00',
   'Anna', '2027-01-08', 'From the meeting',
   '[{"id":"c2","text":" check prices ","done":true},{"id":"c3","text":"Send the deck","done":false}]', true);
insert into public.tasks (id, owner_id, title, raw_input, captured_at, parent_id, deleted_at) values
  ('e1610000-0000-4000-8000-000000000003', '16100000-0000-4000-8000-000000000001', 'Find the PDF', 'x', now(), 'e1610000-0000-4000-8000-000000000002', null),
  ('e1610000-0000-4000-8000-000000000004', '16100000-0000-4000-8000-000000000001', 'Old step', 'x', now(), 'e1610000-0000-4000-8000-000000000002', now());
insert into public.task_attachments (id, owner_id, task_id, file_path, name, mime_type, size_bytes, removed_at) values
  ('a1610000-0000-4000-8000-0000000000a1', '16100000-0000-4000-8000-000000000001', 'e1610000-0000-4000-8000-000000000002',
   '16100000-0000-4000-8000-000000000001/a1.jpg', 'offer.jpg', 'image/jpeg', 1000, null),
  ('a1610000-0000-4000-8000-0000000000a2', '16100000-0000-4000-8000-000000000001', 'e1610000-0000-4000-8000-000000000002',
   '16100000-0000-4000-8000-000000000001/a2.jpg', 'gone.jpg', 'image/jpeg', 1000, now());
insert into public.time_entries (id, owner_id, task_id, kind, started_at, minutes) values
  ('a1610000-0000-4000-8000-0000000000e1', '16100000-0000-4000-8000-000000000001', 'e1610000-0000-4000-8000-000000000002', 'answer', now() - interval '1 hour', 20);
-- A third task with an open merge suggestion into K, closed by the merge.
insert into public.tasks (id, owner_id, title, raw_input, captured_at) values
  ('e1610000-0000-4000-8000-000000000005', '16100000-0000-4000-8000-000000000001', 'Ring Anna on the offer', 'x', now());

create temp table ids (name text primary key, id uuid);
grant all on ids to authenticated;
insert into ids values
  ('km', public.suggest_merge('16100000-0000-4000-8000-000000000001', 'e1610000-0000-4000-8000-000000000002', 'e1610000-0000-4000-8000-000000000001', 0.9, 'm')),
  ('third', public.suggest_merge('16100000-0000-4000-8000-000000000001', 'e1610000-0000-4000-8000-000000000005', 'e1610000-0000-4000-8000-000000000001', 0.9, 'm'));

-- Every row the merge touches, as it was (stamps aside: an undo moves them on).
create temp table before_merge as
select t.id, to_jsonb(t) - 'updated_at' - 'field_edited_at' as row from public.tasks t
where t.owner_id = '16100000-0000-4000-8000-000000000001'
union all select a.id, to_jsonb(a) - 'updated_at' - 'field_edited_at' from public.task_attachments a
where a.owner_id = '16100000-0000-4000-8000-000000000001'
union all select e.id, to_jsonb(e) - 'updated_at' - 'field_edited_at' from public.time_entries e
where e.owner_id = '16100000-0000-4000-8000-000000000001';
grant all on before_merge to authenticated;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"16100000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- --- The merge -------------------------------------------------------------------------------

select is(
  public.merge_tasks((select id from ids where name = 'km')) - 'merge_id',
  jsonb_build_object('kept_id', 'e1610000-0000-4000-8000-000000000001', 'merged_id', 'e1610000-0000-4000-8000-000000000002'),
  'the task captured first stays');
insert into ids select 'merge1', id from public.task_merges where kept_id = 'e1610000-0000-4000-8000-000000000001';

select is(
  (select jsonb_build_array(list_id, important) from public.tasks where id = 'e1610000-0000-4000-8000-000000000001'),
  jsonb_build_array('a1610000-0000-4000-8000-000000000001', true),
  'the kept task''s own list and importance never change');
select is(
  (select jsonb_build_array(due_date, due_time, urgent, waiting_for, follow_up_on) from public.tasks where id = 'e1610000-0000-4000-8000-000000000001'),
  jsonb_build_array('2027-01-10', '09:00:00', true, 'Anna', '2027-01-08'),
  'its empty due date (with time), urgency and waiting-for (with follow-up) are filled');
select is(
  (select field_source ->> 'due_date' from public.tasks where id = 'e1610000-0000-4000-8000-000000000001'),
  'owner', 'as the owner''s edits');
select is(
  (select notes from public.tasks where id = 'e1610000-0000-4000-8000-000000000001'),
  E'Prices in the PDF\n\nMerged from “call Anna about the offer”:\nFrom the meeting',
  'the other''s notes are appended under its title');
select is(
  (select notes from public.task_note_versions where task_id = 'e1610000-0000-4000-8000-000000000001' order by created_at desc limit 1),
  'Prices in the PDF', 'the kept notes are saved as a version');
select is(
  (select jsonb_agg(i ->> 'id') from public.tasks t, jsonb_array_elements(t.checklist) i where t.id = 'e1610000-0000-4000-8000-000000000001'),
  '["c1", "c3"]'::jsonb, 'checklist items are added without repeats');
select is(
  (select array_agg(parent_id order by title) from public.tasks where id in ('e1610000-0000-4000-8000-000000000003', 'e1610000-0000-4000-8000-000000000004')),
  array['e1610000-0000-4000-8000-000000000001', 'e1610000-0000-4000-8000-000000000002']::uuid[],
  'live subtasks move; a deleted one stays');
select is(
  (select array_agg(task_id order by name) from public.task_attachments where owner_id = '16100000-0000-4000-8000-000000000001'),
  array['e1610000-0000-4000-8000-000000000002', 'e1610000-0000-4000-8000-000000000001']::uuid[],
  'live attachments move; a removed one stays');
select is(
  (select jsonb_build_array(e.task_id, t.has_time) from public.time_entries e join public.tasks t on t.id = e.task_id
   where e.id = 'a1610000-0000-4000-8000-0000000000e1'),
  jsonb_build_array('e1610000-0000-4000-8000-000000000001', true),
  'logged time moves, and the kept task shows it');
select is(
  (select jsonb_build_array(deleted_at is not null, merged_into, field_source ->> 'deleted_at') from public.tasks where id = 'e1610000-0000-4000-8000-000000000002'),
  jsonb_build_array(true, 'e1610000-0000-4000-8000-000000000001', 'owner'),
  'the merged task is deleted, pointing at the kept one');
select is(
  (select array_agg(status order by row_id) from public.ai_changes where field = 'merge' and owner_id = '16100000-0000-4000-8000-000000000001'),
  array['accepted', 'superseded'],
  'the suggestion is accepted and other merge suggestions on these tasks are closed');
select throws_ok($$select public.merge_tasks((select id from ids where name = 'km'))$$, '55000', null,
  'an accepted suggestion cannot merge again');
select throws_ok($$select public.merge_tasks((select id from ids where name = 'third'))$$, '55000', null,
  'nor can a closed one');

-- --- Undo ------------------------------------------------------------------------------------

select ok(public.undo_merge((select id from ids where name = 'merge1')) ? 'kept_id', 'the merge is undone');
select is(
  (select count(*)::int from before_merge b
   join (select t.id, to_jsonb(t) - 'updated_at' - 'field_edited_at' as row from public.tasks t
         union all select a.id, to_jsonb(a) - 'updated_at' - 'field_edited_at' from public.task_attachments a
         union all select e.id, to_jsonb(e) - 'updated_at' - 'field_edited_at' from public.time_entries e) now_ on now_.id = b.id
   where now_.row is distinct from b.row),
  0, 'every task, subtask, attachment and time entry is exactly as before');
select is(
  (select notes from public.task_note_versions where task_id = 'e1610000-0000-4000-8000-000000000001' order by created_at desc limit 1),
  E'Prices in the PDF\n\nMerged from “call Anna about the offer”:\nFrom the meeting',
  'the merged notes are kept as a version');
select is(
  (select status from public.ai_changes where id = (select id from ids where name = 'km')),
  'accepted', 'the suggestion stays accepted (it is not suggested again)');
select throws_ok($$select public.undo_merge((select id from ids where name = 'merge1'))$$, '55000', null,
  'a merge is undone once');

-- --- The kept task is the earlier capture, whichever task the suggestion sits on ---------------

reset role;
insert into public.tasks (id, owner_id, title, raw_input, captured_at, notes) values
  ('e1610000-0000-4000-8000-000000000011', '16100000-0000-4000-8000-000000000001', 'Book the dentist', 'x', now() - interval '3 days', repeat('k', 19990));
insert into public.tasks (id, owner_id, title, raw_input, captured_at, notes, due_date) values
  ('e1610000-0000-4000-8000-000000000012', '16100000-0000-4000-8000-000000000001', 'Book dentist', 'x', now() - interval '1 day', repeat('m', 500), '2027-02-01');
insert into public.tasks (id, owner_id, title, raw_input, captured_at, parent_id) values
  ('e1610000-0000-4000-8000-000000000013', '16100000-0000-4000-8000-000000000001', 'Find the number', 'x', now(), 'e1610000-0000-4000-8000-000000000012');
-- The suggestion sits on the older task this time.
insert into ids values
  ('xy', public.suggest_merge('16100000-0000-4000-8000-000000000001', 'e1610000-0000-4000-8000-000000000011', 'e1610000-0000-4000-8000-000000000012', 0.9, 'm'));
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"16100000-0000-4000-8000-000000000001","role":"authenticated"}', true);

select is(
  public.merge_tasks((select id from ids where name = 'xy')) ->> 'kept_id',
  'e1610000-0000-4000-8000-000000000011', 'the earlier capture stays even when the suggestion sits on it');
insert into ids select 'merge2', id from public.task_merges where kept_id = 'e1610000-0000-4000-8000-000000000011';
select is(
  (select jsonb_build_array(char_length(notes), left(notes, 19990) = repeat('k', 19990)) from public.tasks where id = 'e1610000-0000-4000-8000-000000000011'),
  jsonb_build_array(20000, true), 'notes stay within the limit, cutting the appended part, never the kept text');

-- Undo is refused once something the merge touched was edited since.
reset role;
update public.tasks set field_edited_at = field_edited_at || jsonb_build_object('notes', now() + interval '1 minute')
where id = 'e1610000-0000-4000-8000-000000000011';
set local role authenticated;
select throws_ok($$select public.undo_merge((select id from ids where name = 'merge2'))$$, '55000', 'Changed since the merge',
  'not after the kept notes were edited');
reset role;
update public.tasks set field_edited_at = field_edited_at || jsonb_build_object('notes', now(), 'due_date', now() + interval '1 minute')
where id = 'e1610000-0000-4000-8000-000000000011';
set local role authenticated;
select throws_ok($$select public.undo_merge((select id from ids where name = 'merge2'))$$, '55000', 'Changed since the merge',
  'not after a filled field was edited');
reset role;
update public.tasks set field_edited_at = field_edited_at || jsonb_build_object('due_date', now())
where id = 'e1610000-0000-4000-8000-000000000011';
update public.tasks set parent_id = 'e1610000-0000-4000-8000-000000000005' where id = 'e1610000-0000-4000-8000-000000000013';
set local role authenticated;
select throws_ok($$select public.undo_merge((select id from ids where name = 'merge2'))$$, '55000', 'Changed since the merge',
  'not after a moved subtask moved elsewhere');
reset role;
update public.tasks set parent_id = 'e1610000-0000-4000-8000-000000000011' where id = 'e1610000-0000-4000-8000-000000000013';
set local role authenticated;
select ok(public.undo_merge((select id from ids where name = 'merge2')) ? 'kept_id', 'and allowed again once it is back as it was');

-- --- Who may ---------------------------------------------------------------------------------

select set_config('request.jwt.claims', '{"sub":"16100000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select throws_ok($$select public.merge_tasks((select id from ids where name = 'third'))$$, 'P0002', null,
  'another owner cannot merge the owner''s tasks');
select throws_ok($$select public.undo_merge((select id from ids where name = 'merge1'))$$, 'P0002', null,
  'nor undo a merge');
select set_config('request.jwt.claims', '{"sub":"16100000-0000-4000-8000-000000000001","role":"authenticated","client_id":"tool-1"}', true);
select throws_ok($$select public.merge_tasks((select id from ids where name = 'third'))$$, '42501', null,
  'an AI tool''s token cannot merge');
select set_config('request.jwt.claims', '{"sub":"16100000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select throws_ok(
  $$insert into public.task_merges (owner_id, kept_id, merged_id, moved) values
    ('16100000-0000-4000-8000-000000000001', 'e1610000-0000-4000-8000-000000000001', 'e1610000-0000-4000-8000-000000000002', '{}')$$,
  '42501', null, 'merges are written only by the functions');
select throws_ok(
  $$select sync.apply_task_change(jsonb_build_object('row_id', 'e1610000-0000-4000-8000-000000000001', 'edited_at', now(),
      'fields', jsonb_build_object('merged_into', 'e1610000-0000-4000-8000-000000000005')))$$,
  '22023', null, 'a device cannot set merged_into');
reset role;

select * from finish();
rollback;
