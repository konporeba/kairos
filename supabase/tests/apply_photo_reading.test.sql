-- S-14 phase 1: a photo reading written onto its task (migration 20270118100000_apply_photo_reading.sql).
-- The title only while untouched and only for a new capture; empty dates filled, the owner's kept;
-- details appended to the notes with a version, never cutting the owner's text; further items as
-- subtasks, duplicates skipped; keep? only when unsure; one batch, applied once; AI sort waits for
-- a fresh photo capture's reading; F8 still refuses the AI's notes everywhere else.
begin;
create extension if not exists pgtap with schema extensions;
select plan(39);

insert into auth.users (id, aud, role, email) values
  ('14200000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'apply-photo@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"14200000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- A capture an hour ago; p_extra may add fields (stamped at the capture too).
create function pg_temp.task(p_id uuid, p_title text, p_extra jsonb default '{}', p_ago interval default interval '1 hour')
returns void language sql as $$
  select public.apply_changes(jsonb_build_array(jsonb_build_object(
    'entity', 'task', 'row_id', p_id, 'edited_at', now() - p_ago, 'source', 'owner',
    'fields', jsonb_build_object('title', p_title, 'raw_input', p_title, 'captured_at', now() - p_ago) || p_extra)));
$$;
-- An owner edit made p_ago before now.
create function pg_temp.edit(p_id uuid, p_fields jsonb, p_ago interval) returns void language sql as $$
  select public.apply_changes(jsonb_build_array(jsonb_build_object(
    'entity', 'task', 'row_id', p_id, 'edited_at', now() - p_ago, 'source', 'owner', 'fields', p_fields)));
$$;
-- Attaches a photo to read and returns its reading's id.
create function pg_temp.photo(p_task uuid, p_file text, p_mode text) returns uuid language plpgsql as $$
declare v_att uuid := gen_random_uuid();
begin
  insert into storage.objects (bucket_id, name) values ('attachments', '14200000-0000-4000-8000-000000000001/' || p_file);
  perform public.apply_changes(jsonb_build_array(jsonb_build_object(
    'entity', 'task_attachment', 'row_id', v_att, 'edited_at', now(), 'source', 'owner',
    'fields', jsonb_build_object('task_id', p_task, 'file_path', '14200000-0000-4000-8000-000000000001/' || p_file,
                                 'name', p_file, 'mime_type', 'image/jpeg', 'size_bytes', 1000, 'read_mode', p_mode))));
  return (select r.id from public.photo_readings r where r.attachment_id = v_att);
end $$;

-- t1: a photo capture with owner notes and a subtask. t2: a photo capture the owner retitled,
-- dated and whose start they cleared. t3: an open task (add mode). t4, t5: long notes. t6: notes
-- edited by the owner after the reading began.
select pg_temp.task('e1420000-0000-4000-8000-000000000001', 'boiler service',
  '{"capture_kind": "photo", "notes": "Ask about the warranty"}');
select pg_temp.task('e1420000-0000-4000-8000-000000000011', 'Pay the invoice', '{"parent_id": "e1420000-0000-4000-8000-000000000001"}');
select pg_temp.task('e1420000-0000-4000-8000-000000000002', 'letter', '{"capture_kind": "photo"}');
select pg_temp.edit('e1420000-0000-4000-8000-000000000002',
  '{"title": "Read the letter", "due_date": "2027-03-01", "start_date": null}', interval '50 minutes');
select pg_temp.task('e1420000-0000-4000-8000-000000000003', 'Fix the bike');
select pg_temp.task('e1420000-0000-4000-8000-000000000004', 'Long notes', jsonb_build_object('notes', repeat('a', 19990)));
select pg_temp.task('e1420000-0000-4000-8000-000000000005', 'Full notes', jsonb_build_object('notes', repeat('a', 20000)));
select pg_temp.task('e1420000-0000-4000-8000-000000000006', 'Busy notes');
select pg_temp.edit('e1420000-0000-4000-8000-000000000006', '{"notes": "Typing now"}', interval '-1 minute');

create temp table r_ as select
  pg_temp.photo('e1420000-0000-4000-8000-000000000001', 'p1.jpg', 'new') as r1,
  pg_temp.photo('e1420000-0000-4000-8000-000000000002', 'p2.jpg', 'new') as r2,
  pg_temp.photo('e1420000-0000-4000-8000-000000000003', 'p3.jpg', 'add') as r3,
  pg_temp.photo('e1420000-0000-4000-8000-000000000004', 'p4.jpg', 'add') as r4,
  pg_temp.photo('e1420000-0000-4000-8000-000000000005', 'p5.jpg', 'add') as r5,
  pg_temp.photo('e1420000-0000-4000-8000-000000000006', 'p6.jpg', 'add') as r6;

reset role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
grant select on r_ to authenticated;
-- Claimed now, as read-photo would.
update public.photo_readings set status = 'running', attempt = 1, claimed_at = now();

-- --- A new capture, read in full -----------------------------------------------------------------

create temp table out1 as select public.apply_photo_reading((select r1 from r_), '{
  "title": "Service the gas boiler", "details": "Ref 12/AB, call 600 100 200",
  "due_date": "2027-02-03", "due_time": "10:30", "start_date": "2027-02-01",
  "items": ["Call the installer", "Pay the invoice", "call the installer"],
  "confident": false, "model": "claude-haiku"}'::jsonb) as o;

select results_eq(
  $$ select title, raw_input, due_date, due_time, start_date from public.tasks where id = 'e1420000-0000-4000-8000-000000000001' $$,
  $$ values ('Service the gas boiler', 'boiler service', '2027-02-03'::date, '10:30'::time, '2027-02-01'::date) $$,
  'an untouched title is replaced and empty dates are filled');
select is((select notes from public.tasks where id = 'e1420000-0000-4000-8000-000000000001'),
  E'Ask about the warranty\n\nRef 12/AB, call 600 100 200',
  'the details are appended after the owner''s notes, a blank line between');
select results_eq(
  $$ select notes, source from public.task_note_versions where task_id = 'e1420000-0000-4000-8000-000000000001' $$,
  $$ values ('Ask about the warranty', 'ai') $$,
  'the replaced notes are kept as a version');
select ok((select field_source ->> 'notes' = 'ai' and field_source ->> 'title' = 'ai' and field_source ->> 'due_date' = 'ai'
           from public.tasks where id = 'e1420000-0000-4000-8000-000000000001'),
  'every value is stamped as the AI''s');
select results_eq(
  $$ select field, kind, model from public.ai_changes
     where row_id = 'e1420000-0000-4000-8000-000000000001' and batch_id = (select r1 from r_) order by field $$,
  $$ values ('due_date', 'applied', 'claude-haiku'), ('due_time', 'applied', 'claude-haiku'), ('keep', 'suggested', 'claude-haiku'),
            ('notes', 'applied', 'claude-haiku'), ('start_date', 'applied', 'claude-haiku'), ('title', 'applied', 'claude-haiku') $$,
  'each value is logged in one batch, the reading''s, with keep? when unsure');
select results_eq(
  $$ select before, after from public.ai_changes where row_id = 'e1420000-0000-4000-8000-000000000001' and field = 'title' $$,
  $$ values ('"boiler service"'::jsonb, '"Service the gas boiler"'::jsonb) $$,
  'with its before and after');
select results_eq(
  $$ select t.title, t.ai_sorted_at is not null, t.field_source ->> 'title' from public.tasks t
     where t.parent_id = 'e1420000-0000-4000-8000-000000000001' order by t.title $$,
  $$ values ('Call the installer', true, 'ai'), ('Pay the invoice', false, 'owner') $$,
  'a further item becomes a sorted AI subtask; one matching a subtask, or a repeat, is skipped');
select is(
  (select count(*)::int from public.ai_changes a join public.tasks t on t.id = a.row_id
   where t.parent_id = 'e1420000-0000-4000-8000-000000000001' and a.field = 'created' and a.batch_id = (select r1 from r_)),
  1, 'the new subtask has a created row in the batch');
select is((select o -> 'subtasks' from out1), '1'::jsonb, 'the result counts the subtasks');
select is((select o ->> 'batch_id' from out1), (select r1::text from r_), 'and names the batch');
select ok((select o -> 'skipped' ? 'subtask' from out1), 'and lists what was skipped');

select is(
  public.apply_photo_reading((select r1 from r_), '{"title": "Again", "items": ["Another"], "confident": true}'::jsonb) -> 'already_applied',
  'true'::jsonb, 'a reading is applied once');
select is((select title from public.tasks where id = 'e1420000-0000-4000-8000-000000000001'), 'Service the gas boiler',
  'a second call changes nothing');
select is((select count(*)::int from public.tasks where parent_id = 'e1420000-0000-4000-8000-000000000001'), 2,
  'and adds no subtask');

-- --- The owner's values stay ---------------------------------------------------------------------

create temp table out2 as select public.apply_photo_reading((select r2 from r_), '{
  "title": "A letter from the bank", "due_date": "2027-02-03", "start_date": "2027-02-01", "items": [], "confident": true}'::jsonb) as o;
select results_eq(
  $$ select title, due_date, start_date from public.tasks where id = 'e1420000-0000-4000-8000-000000000002' $$,
  $$ values ('Read the letter', '2027-03-01'::date, null::date) $$,
  'an edited title, an owner date and a start the owner cleared all stay');
select ok((select o -> 'skipped' ? 'title' and o -> 'skipped' ? 'due_date' and o -> 'skipped' ? 'start_date' from out2),
  'each is listed as skipped');
select is((select count(*)::int from public.ai_changes where batch_id = (select r2 from r_)), 0,
  'nothing is logged, and no keep? when sure');

-- --- Add mode --------------------------------------------------------------------------------------

select public.apply_photo_reading((select r3 from r_), '{
  "title": "Something else", "details": "Chain size: 9-speed", "items": ["Buy a chain"], "confident": false}'::jsonb);
select results_eq(
  $$ select title, notes from public.tasks where id = 'e1420000-0000-4000-8000-000000000003' $$,
  $$ values ('Fix the bike', 'Chain size: 9-speed') $$,
  'add mode never changes the title; details fill empty notes without a blank line');
select is((select count(*)::int from public.tasks where parent_id = 'e1420000-0000-4000-8000-000000000003'), 1,
  'and adds its items as subtasks');
select is((select count(*)::int from public.ai_changes where batch_id = (select r3 from r_) and field = 'keep'), 0,
  'and never asks keep?');

-- --- Notes limits ------------------------------------------------------------------------------------

select public.apply_photo_reading((select r4 from r_), jsonb_build_object('details', repeat('b', 100)));
select ok((select char_length(notes) = 20000 and left(notes, 19990) = repeat('a', 19990) and right(notes, 8) = repeat('b', 8)
           from public.tasks where id = 'e1420000-0000-4000-8000-000000000004'),
  'at the 20,000 cap the details are cut, never the owner''s text');
select is(
  public.apply_photo_reading((select r5 from r_), jsonb_build_object('details', 'More')) -> 'skipped',
  '["notes"]'::jsonb, 'full notes get nothing appended');
select is((select notes from public.tasks where id = 'e1420000-0000-4000-8000-000000000005'), repeat('a', 20000),
  'and stay as they were');
select is(
  public.apply_photo_reading((select r6 from r_), jsonb_build_object('details', 'From the photo')) -> 'skipped',
  '["notes"]'::jsonb, 'notes the owner edited since the reading began are left alone');
select is((select notes from public.tasks where id = 'e1420000-0000-4000-8000-000000000006'), 'Typing now',
  'and keep the owner''s text');

-- --- Refusals -----------------------------------------------------------------------------------------

update public.photo_readings set status = 'done' where id = (select r3 from r_);
select throws_ok($$ select public.apply_photo_reading((select r3 from r_), '{"details": "x"}'::jsonb) $$,
  '55000', null, 'only a running reading is applied');
select throws_ok($$ select public.apply_photo_reading((select r1 from r_), '[]'::jsonb) $$,
  '22023', null, 'a reading is a JSON object');

-- --- Undo ---------------------------------------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"14200000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select public.apply_changes(jsonb_build_array(jsonb_build_object(
  'entity', 'task', 'row_id', 'e1420000-0000-4000-8000-000000000001', 'edited_at', now() + interval '1 second', 'source', 'owner',
  'fields', '{"title": "boiler service", "due_date": null, "start_date": null, "notes": "Ask about the warranty"}'::jsonb)));
select results_eq(
  $$ select title, due_date, start_date, notes from public.tasks where id = 'e1420000-0000-4000-8000-000000000001' $$,
  $$ values ('boiler service', null::date, null::date, 'Ask about the warranty') $$,
  'Undo (owner edits back to before) reverts the title, dates and notes');

-- --- F8 still holds -----------------------------------------------------------------------------------

select throws_ok(
  $$ select public.apply_changes('[{"entity": "task", "row_id": "e1420000-0000-4000-8000-000000000003", "edited_at": "2030-01-01T00:00:00Z",
       "source": "ai", "fields": {"notes": "Rewritten"}}]'::jsonb) $$,
  '22023', 'the AI may not set notes', 'the AI still may not write notes through apply_changes');

-- --- AI sort waits for a photo's reading ---------------------------------------------------------

select pg_temp.task('e1420000-0000-4000-8000-000000000021', 'fresh photo', '{"capture_kind": "photo"}');
select pg_temp.task('e1420000-0000-4000-8000-000000000022', 'old photo', '{"capture_kind": "photo"}', interval '2 days');
select pg_temp.task('e1420000-0000-4000-8000-000000000023', 'typed capture');
select pg_temp.task('e1420000-0000-4000-8000-000000000024', 'failed photo', '{"capture_kind": "photo"}');
create temp table r2_ as select
  pg_temp.photo('e1420000-0000-4000-8000-000000000021', 's1.jpg', 'new') as s1,
  pg_temp.photo('e1420000-0000-4000-8000-000000000024', 's4.jpg', 'new') as s4;
reset role;
grant select on r2_ to authenticated;
update public.photo_readings set status = 'failed' where id = (select s4 from r2_);

select is_empty(
  $$ select 1 from public.claim_ai_sort('14200000-0000-4000-8000-000000000001', array['e1420000-0000-4000-8000-000000000021']::uuid[], false, 20) $$,
  'AI sort skips a fresh photo capture until its photo is read');
select is_empty(
  $$ select 1 from public.claim_ai_sort('14200000-0000-4000-8000-000000000001', array['e1420000-0000-4000-8000-000000000021']::uuid[], true, 20) $$,
  'even when forced');
update public.photo_readings set status = 'running', claimed_at = now() where id = (select s1 from r2_);
select is_empty(
  $$ select 1 from public.claim_ai_sort('14200000-0000-4000-8000-000000000001', array['e1420000-0000-4000-8000-000000000021']::uuid[], false, 20) $$,
  'or while it is being read');
update public.photo_readings set status = 'done' where id = (select s1 from r2_);
select results_eq(
  $$ select id from public.claim_ai_sort('14200000-0000-4000-8000-000000000001', array['e1420000-0000-4000-8000-000000000021']::uuid[], false, 20) $$,
  $$ values ('e1420000-0000-4000-8000-000000000021'::uuid) $$,
  'and sorts it once the reading is done');
select results_eq(
  $$ select id from public.claim_ai_sort('14200000-0000-4000-8000-000000000001', array['e1420000-0000-4000-8000-000000000024']::uuid[], false, 20) $$,
  $$ values ('e1420000-0000-4000-8000-000000000024'::uuid) $$,
  'or once it failed');
select results_eq(
  $$ select id from public.claim_ai_sort('14200000-0000-4000-8000-000000000001', array['e1420000-0000-4000-8000-000000000022']::uuid[], false, 20) $$,
  $$ values ('e1420000-0000-4000-8000-000000000022'::uuid) $$,
  'a photo capture older than a day is sorted without its reading');
select results_eq(
  $$ select id from public.claim_ai_sort('14200000-0000-4000-8000-000000000001', array['e1420000-0000-4000-8000-000000000023']::uuid[], false, 20) $$,
  $$ values ('e1420000-0000-4000-8000-000000000023'::uuid) $$,
  'other captures are sorted as before');

-- Review fix F1: a photo capture with no reading waits 30 minutes from reaching the server, not a day.
select pg_temp.task('e1420000-0000-4000-8000-000000000025', 'photo never attached', '{"capture_kind": "photo"}');
select pg_temp.task('e1420000-0000-4000-8000-000000000026', 'photo still uploading', '{"capture_kind": "photo"}');
select pg_temp.task('e1420000-0000-4000-8000-000000000027', 'slow reading', '{"capture_kind": "photo"}');
create temp table r3_ as select pg_temp.photo('e1420000-0000-4000-8000-000000000027', 's7.jpg', 'new') as s7;
reset role;
update public.tasks set created_at = now() - interval '31 minutes'
  where id in ('e1420000-0000-4000-8000-000000000025', 'e1420000-0000-4000-8000-000000000027');

select is_empty(
  $$ select 1 from public.claim_ai_sort('14200000-0000-4000-8000-000000000001', array['e1420000-0000-4000-8000-000000000026']::uuid[], false, 20) $$,
  'a fresh photo capture with no reading yet waits for its upload');
select results_eq(
  $$ select id from public.claim_ai_sort('14200000-0000-4000-8000-000000000001', array['e1420000-0000-4000-8000-000000000025']::uuid[], false, 20) $$,
  $$ values ('e1420000-0000-4000-8000-000000000025'::uuid) $$,
  'and is sorted 30 minutes after reaching the server if no reading came');
select is_empty(
  $$ select 1 from public.claim_ai_sort('14200000-0000-4000-8000-000000000001', array['e1420000-0000-4000-8000-000000000027']::uuid[], false, 20) $$,
  'a queued reading still holds the sort past 30 minutes');

select * from finish();
rollback;
