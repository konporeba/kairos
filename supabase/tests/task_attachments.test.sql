-- S-15 phase 2: attachments (migration 20270117100000_task_attachments.sql). The private bucket
-- and its limits; owner-only storage by folder; task_attachments through apply_changes (upload
-- first, 20 live per task, only removed_at changes, later edit wins); repeat copies link the same
-- files; storage used counts a shared file once; both searches match attachment names.
-- The bucket's size and type limits are enforced by the Storage API, not SQL: checked here as
-- the bucket's settings.
begin;
create extension if not exists pgtap with schema extensions;
select plan(31);

insert into auth.users (id, aud, role, email) values
  ('15200000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'att-owner@example.com'),
  ('15200000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'att-other@example.com');

-- --- The bucket ---------------------------------------------------------------------------------

select results_eq(
  $$ select public, file_size_limit from storage.buckets where id = 'attachments' $$,
  $$ values (false, 10485760::bigint) $$,
  'the attachments bucket is private with a 10 MB limit'
);
select ok(
  (select 'application/pdf' = any (allowed_mime_types) and 'image/jpeg' = any (allowed_mime_types)
          and 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' = any (allowed_mime_types)
   from storage.buckets where id = 'attachments'),
  'it takes images, PDFs and office files'
);
select ok(
  (select not ('application/zip' = any (allowed_mime_types)) and not ('text/html' = any (allowed_mime_types))
   from storage.buckets where id = 'attachments'),
  'and refuses unlisted types such as zip and html'
);

-- --- Storage by folder ----------------------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"15200000-0000-4000-8000-000000000001","role":"authenticated"}', true);

select lives_ok(
  $$ insert into storage.objects (bucket_id, name) values
       ('attachments', '15200000-0000-4000-8000-000000000001/f0000000-0000-4000-8000-000000000001'),
       ('attachments', '15200000-0000-4000-8000-000000000001/f0000000-0000-4000-8000-000000000002'),
       ('attachments', '15200000-0000-4000-8000-000000000001/f0000000-0000-4000-8000-000000000003') $$,
  'the owner uploads into their own folder'
);
select throws_ok(
  $$ insert into storage.objects (bucket_id, name) values ('attachments', '15200000-0000-4000-8000-000000000002/planted') $$,
  '42501', null, 'not into another owner''s folder'
);
select is(
  (select count(*)::int from storage.objects where bucket_id = 'attachments'), 3,
  'the owner reads their own files'
);
create function pg_temp.updated_objects() returns int language plpgsql as $$
declare n int;
begin
  update storage.objects set name = name where bucket_id = 'attachments';
  get diagnostics n = row_count;
  return n;
end $$;
create function pg_temp.deleted_objects() returns int language plpgsql as $$
declare n int;
begin
  delete from storage.objects where bucket_id = 'attachments';
  get diagnostics n = row_count;
  return n;
end $$;
select is(pg_temp.updated_objects(), 0, 'nobody renames or replaces a file through the API');
select throws_ok(
  $$ select pg_temp.deleted_objects() $$,
  null, null, 'nor deletes one in SQL (the purge job deletes through the Storage API)'
);

select set_config('request.jwt.claims', '{"sub":"15200000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select is((select count(*)::int from storage.objects where bucket_id = 'attachments'), 0, 'another user reads none of them');
select set_config('request.jwt.claims',
  '{"sub":"15200000-0000-4000-8000-000000000001","role":"authenticated","client_id":"tool-1"}', true);
select is((select count(*)::int from storage.objects where bucket_id = 'attachments'), 0, 'a tool token reads no files');
select throws_ok(
  $$ insert into storage.objects (bucket_id, name) values ('attachments', '15200000-0000-4000-8000-000000000001/by-tool') $$,
  '42501', null, 'nor uploads one'
);
reset role;
set local role anon;
select is((select count(*)::int from storage.objects where bucket_id = 'attachments'), 0, 'anon reads no files');
reset role;

-- --- task_attachments ------------------------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"15200000-0000-4000-8000-000000000001","role":"authenticated"}', true);

create function pg_temp.apply(p_entity text, p_row uuid, p_at timestamptz, p_fields jsonb) returns jsonb language sql as $$
  select public.apply_changes(jsonb_build_array(jsonb_build_object(
    'id', gen_random_uuid(), 'entity', p_entity, 'row_id', p_row, 'edited_at', p_at, 'source', 'owner', 'fields', p_fields)))
$$;
create function pg_temp.attach(p_row uuid, p_task uuid, p_file text, p_name text, p_size bigint default 1000) returns jsonb language sql as $$
  select pg_temp.apply('task_attachment', p_row, '2027-01-17 09:00+00', jsonb_build_object(
    'task_id', p_task, 'file_path', '15200000-0000-4000-8000-000000000001/' || p_file,
    'name', p_name, 'mime_type', 'application/pdf', 'size_bytes', p_size))
$$;

select pg_temp.apply('task', 'e1520000-0000-4000-8000-000000000001', '2027-01-17 08:00+00',
  '{"title": "Service the boiler", "raw_input": "Service the boiler", "captured_at": "2027-01-17T08:00:00Z",
    "due_date": "2027-01-18", "repeat_rule": "DTSTART:20270118\nRRULE:FREQ=YEARLY;INTERVAL=1"}');

select lives_ok(
  $$ select pg_temp.attach('a1520000-0000-4000-8000-000000000001', 'e1520000-0000-4000-8000-000000000001',
                           'f0000000-0000-4000-8000-000000000001', 'Gwarancja kotła.pdf', 2000000) $$,
  'the owner attaches an uploaded file to their task'
);
select results_eq(
  $$ select name, size_bytes, owner_id::text from public.task_attachments where id = 'a1520000-0000-4000-8000-000000000001' $$,
  $$ values ('Gwarancja kotła.pdf'::text, 2000000::bigint, '15200000-0000-4000-8000-000000000001'::text) $$,
  'the row is the owner''s'
);
select throws_ok(
  $$ select pg_temp.attach(gen_random_uuid(), 'e1520000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-00000000dead', 'missing.pdf') $$,
  '22023', 'the attachment''s file is not uploaded', 'a row whose file was never uploaded is refused'
);
select throws_ok(
  $$ select pg_temp.apply('task_attachment', gen_random_uuid(), now(), jsonb_build_object(
       'task_id', 'e1520000-0000-4000-8000-000000000001',
       'file_path', '15200000-0000-4000-8000-000000000002/f0000000-0000-4000-8000-000000000001',
       'name', 'x.pdf', 'mime_type', 'application/pdf', 'size_bytes', 10)) $$,
  '22023', null, 'a path outside the owner''s folder is refused'
);
select throws_ok(
  $$ select pg_temp.apply('task_attachment', gen_random_uuid(), now(), jsonb_build_object(
       'task_id', 'e1520000-0000-4000-8000-000000000001',
       'file_path', '15200000-0000-4000-8000-000000000001/f0000000-0000-4000-8000-000000000002',
       'name', 'x.zip', 'mime_type', 'application/zip', 'size_bytes', 10)) $$,
  '23514', null, 'an unlisted type is refused'
);
select throws_ok(
  $$ select pg_temp.attach(gen_random_uuid(), 'e1520000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000002', 'big.pdf', 11000000) $$,
  '23514', null, 'a file over 10 MB is refused'
);
select throws_ok(
  $$ update public.task_attachments set purged_at = now() $$,
  '42501', null, 'purged_at is server-only'
);

-- Remove and Undo: later edit wins.
select pg_temp.apply('task_attachment', 'a1520000-0000-4000-8000-000000000001', '2027-01-17 10:00+00', '{"removed_at": "2027-01-17T10:00:00Z"}');
select pg_temp.apply('task_attachment', 'a1520000-0000-4000-8000-000000000001', '2027-01-17 09:30+00', '{"removed_at": null}');
select isnt((select removed_at from public.task_attachments where id = 'a1520000-0000-4000-8000-000000000001'), null,
  'a stale Undo loses to a later Remove');
select pg_temp.apply('task_attachment', 'a1520000-0000-4000-8000-000000000001', '2027-01-17 11:00+00', '{"removed_at": null}');
select is((select removed_at from public.task_attachments where id = 'a1520000-0000-4000-8000-000000000001'), null,
  'a later Undo brings it back');
select pg_temp.apply('task_attachment', 'a1520000-0000-4000-8000-000000000001', '2027-01-17 12:00+00', '{"name": "renamed.pdf"}');
select is((select name from public.task_attachments where id = 'a1520000-0000-4000-8000-000000000001'), 'Gwarancja kotła.pdf',
  'what was attached never changes (an edit to it is ignored)');

-- The cap: 20 live per task (a removed one does not count).
select pg_temp.apply('task', 'e1520000-0000-4000-8000-000000000002', '2027-01-17 08:00+00',
  '{"title": "Many files", "raw_input": "Many files", "captured_at": "2027-01-17T08:00:00Z"}');
select pg_temp.attach(gen_random_uuid(), 'e1520000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000002', 'copy ' || n || '.pdf', 500)
from generate_series(1, 20) as n;
select throws_ok(
  $$ select pg_temp.attach(gen_random_uuid(), 'e1520000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000003', '21st.pdf') $$,
  '22023', 'a task holds at most 20 attachments', 'a task holds at most 20 live attachments'
);

-- --- Repeat copies and storage used ---------------------------------------------------------------

select pg_temp.attach('a1520000-0000-4000-8000-000000000002', 'e1520000-0000-4000-8000-000000000001',
                      'f0000000-0000-4000-8000-000000000003', 'Faktura.pdf', 300000);
select pg_temp.apply('task_attachment', 'a1520000-0000-4000-8000-000000000002', '2027-01-17 12:00+00', '{"removed_at": "2027-01-17T12:00:00Z"}');

select pg_temp.apply('task', 'e1520000-0000-4000-8000-000000000003', '2027-01-17 13:00+00',
  '{"title": "Service the boiler", "raw_input": "Service the boiler", "captured_at": "2027-01-17T13:00:00Z",
    "due_date": "2028-01-18", "repeat_of": "e1520000-0000-4000-8000-000000000001"}');
select results_eq(
  $$ select name, file_path from public.task_attachments where task_id = 'e1520000-0000-4000-8000-000000000003' $$,
  $$ values ('Gwarancja kotła.pdf'::text, '15200000-0000-4000-8000-000000000001/f0000000-0000-4000-8000-000000000001'::text) $$,
  'the next copy links the original''s live files only, without a re-upload'
);
select isnt(
  (select id from public.task_attachments where task_id = 'e1520000-0000-4000-8000-000000000003'),
  'a1520000-0000-4000-8000-000000000001'::uuid,
  'as a row of its own, so removing it on one task leaves the other'
);

-- Files: …01 (2,000,000, linked twice), …02 (500 × 20 links, one file), …03 (300,000, removed but not purged).
select is(public.attachment_storage_used(), 2300500::bigint, 'storage used counts each file once, removed ones until purged');

-- --- Search ---------------------------------------------------------------------------------------

select pg_temp.apply('task', 'e1520000-0000-4000-8000-000000000001', '2027-01-17 14:00+00',
  jsonb_build_object('completed_at', now() - interval '10 days'));
select results_eq(
  $$ select id from public.search_completed_tasks('gwarancja kotl') $$,
  $$ values ('e1520000-0000-4000-8000-000000000001'::uuid) $$,
  'completed-task search matches a live attachment''s name'
);
select is_empty($$ select id from public.search_completed_tasks('faktura') $$, 'not a removed one''s');

select set_config('request.jwt.claims', '{"sub":"15200000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select is_empty($$ select 1 from public.task_attachments $$, 'another user sees no attachment rows');
select set_config('request.jwt.claims',
  '{"sub":"15200000-0000-4000-8000-000000000001","role":"authenticated","client_id":"tool-1"}', true);
select is_empty($$ select 1 from public.task_attachments $$, 'a tool token sees none either');

reset role;
select results_eq(
  $$ select id from public.agent_search_tasks('15200000-0000-4000-8000-000000000001', 'gwarancja', false) $$,
  $$ values ('e1520000-0000-4000-8000-000000000003'::uuid) $$,
  'the AI tools'' search matches the copy''s linked file name'
);

select * from finish();
rollback;
