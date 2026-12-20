-- S-12 phase 3: meeting notes through apply_changes (migration 20261229120000). The owner may
-- create and edit pasted notes (title, start, text) and nothing else: not Wispr notes, not the
-- status columns, not another owner's notes; the AI may not write notes this way.
begin;
create extension if not exists pgtap with schema extensions;
select plan(13);

insert into auth.users (id, aud, role, email) values
  ('1d000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'mns-owner@example.com'),
  ('1d000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'mns-other@example.com');

insert into public.meeting_notes (id, owner_id, origin, wispr_meeting_id, title, started_at, summary) values
  ('2d000000-0000-4000-8000-000000000001', '1d000000-0000-4000-8000-000000000001', 'wispr', 'w-1', 'Weekly sync',
   '2026-12-18T09:00:00Z', 'From Wispr'),
  ('2d000000-0000-4000-8000-000000000002', '1d000000-0000-4000-8000-000000000002', 'paste', null, 'Not mine',
   '2026-12-18T14:00:00Z', 'other owner');

select ok(not has_column_privilege('authenticated', 'public.meeting_notes', 'status', 'INSERT')
          and not has_column_privilege('authenticated', 'public.meeting_notes', 'status', 'UPDATE')
          and not has_column_privilege('authenticated', 'public.meeting_notes', 'origin', 'UPDATE')
          and not has_column_privilege('authenticated', 'public.meeting_notes', 'wispr_meeting_id', 'INSERT')
          and not has_column_privilege('authenticated', 'public.meeting_notes', 'processed_at', 'UPDATE')
          and has_column_privilege('authenticated', 'public.meeting_notes', 'summary', 'UPDATE'),
          'the owner may write only a note''s own fields, never its status');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1d000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- A paste, created through sync.
select is(
  (public.apply_changes(jsonb_build_array(jsonb_build_object(
    'id', 'cd000000-0000-4000-8000-000000000001', 'entity', 'meeting_note', 'row_id', '3d000000-0000-4000-8000-000000000001',
    'edited_at', '2026-12-20T09:00:00Z', 'source', 'owner',
    'fields', jsonb_build_object('origin', 'paste', 'title', '  ', 'started_at', '2026-12-20T08:00:00Z', 'summary', 'Tom will check pricing')
  ))) -> 'meeting_note' -> 0 ->> 'status'),
  'pending', 'a pasted note is created through sync and waits to be read');
select results_eq(
  $$ select origin, title, summary, owner_id::text from public.meeting_notes where id = '3d000000-0000-4000-8000-000000000001' $$,
  $$ values ('paste'::text, 'Meeting notes'::text, 'Tom will check pricing'::text, '1d000000-0000-4000-8000-000000000001'::text) $$,
  'it is the owner''s, with the default title for a blank one');

select public.apply_changes(jsonb_build_array(jsonb_build_object(
  'id', 'cd000000-0000-4000-8000-000000000002', 'entity', 'meeting_note', 'row_id', '3d000000-0000-4000-8000-000000000001',
  'edited_at', '2026-12-20T09:05:00Z', 'source', 'owner',
  'fields', jsonb_build_object('title', 'Supplier call', 'summary', '')
)));
select results_eq(
  $$ select title, summary from public.meeting_notes where id = '3d000000-0000-4000-8000-000000000001' $$,
  $$ values ('Supplier call'::text, 'Tom will check pricing'::text) $$,
  'the owner renames a paste; blank text keeps what it said');

select throws_ok(
  $$ select public.apply_changes(jsonb_build_array(jsonb_build_object(
       'id', 'cd000000-0000-4000-8000-000000000003', 'entity', 'meeting_note', 'row_id', '3d000000-0000-4000-8000-000000000001',
       'edited_at', '2026-12-20T09:06:00Z', 'source', 'owner', 'fields', jsonb_build_object('status', 'done')))) $$,
  '22023', null, 'the status is not a field the owner may send');
select throws_ok(
  $$ select public.apply_changes(jsonb_build_array(jsonb_build_object(
       'id', 'cd000000-0000-4000-8000-000000000004', 'entity', 'meeting_note', 'row_id', '2d000000-0000-4000-8000-000000000001',
       'edited_at', '2026-12-20T09:06:00Z', 'source', 'owner', 'fields', jsonb_build_object('summary', 'rewritten')))) $$,
  '22023', 'only pasted meeting notes can be changed', 'a Wispr note cannot be changed');
select throws_ok(
  $$ select public.apply_changes(jsonb_build_array(jsonb_build_object(
       'id', 'cd000000-0000-4000-8000-000000000005', 'entity', 'meeting_note', 'row_id', '3d000000-0000-4000-8000-000000000009',
       'edited_at', '2026-12-20T09:06:00Z', 'source', 'owner',
       'fields', jsonb_build_object('origin', 'wispr', 'started_at', '2026-12-20T08:00:00Z', 'summary', 'x')))) $$,
  '22023', null, 'the device cannot create a Wispr note');
select throws_ok(
  $$ select public.apply_changes(jsonb_build_array(jsonb_build_object(
       'id', 'cd000000-0000-4000-8000-000000000006', 'entity', 'meeting_note', 'row_id', '3d000000-0000-4000-8000-000000000010',
       'edited_at', '2026-12-20T09:06:00Z', 'source', 'ai',
       'fields', jsonb_build_object('started_at', '2026-12-20T08:00:00Z', 'summary', 'x')))) $$,
  '22023', null, 'the AI may not write meeting notes');
select throws_ok(
  $$ select public.apply_changes(jsonb_build_array(jsonb_build_object(
       'id', 'cd000000-0000-4000-8000-000000000007', 'entity', 'meeting_note', 'row_id', '3d000000-0000-4000-8000-000000000011',
       'edited_at', '2026-12-20T09:06:00Z', 'source', 'owner', 'fields', jsonb_build_object('started_at', '2026-12-20T08:00:00Z')))) $$,
  '22023', null, 'a new paste needs its text');

-- Straight table writes are held to the same rules.
select throws_ok(
  $$ update public.meeting_notes set status = 'done' where id = '3d000000-0000-4000-8000-000000000001' $$,
  '42501', null, 'the owner cannot set a paste''s status directly');
update public.meeting_notes set summary = 'rewritten' where id = '2d000000-0000-4000-8000-000000000001';
select is((select summary from public.meeting_notes where id = '2d000000-0000-4000-8000-000000000001'), 'From Wispr',
          'a direct update does not reach a Wispr note');
update public.meeting_notes set summary = 'rewritten' where id = '2d000000-0000-4000-8000-000000000002';

-- Another owner's paste, as that owner sees it.
select set_config('request.jwt.claims', '{"sub":"1d000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select is((select summary from public.meeting_notes where id = '2d000000-0000-4000-8000-000000000002'), 'other owner',
          'another owner''s paste is out of reach');
select is((select count(*)::int from public.meeting_notes), 1, 'each owner sees only their own notes');

select * from finish();
rollback;
