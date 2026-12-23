-- S-14 phase 1: photo captures and the reading queue (migrations 20270118090000_photo_readings.sql
-- and 20270118110000_photo_reading_job.sql). capture_kind is the owner's, insert only; an image
-- attachment with read_mode queues exactly one reading; readings are the owner's to read, never
-- to write; claim, stale claim and the attempt limit; Try again is owner-only and capped; the
-- sweep job reports missing set-up.
begin;
create extension if not exists pgtap with schema extensions;
select plan(39);

insert into auth.users (id, aud, role, email) values
  ('14100000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'photo-owner@example.com'),
  ('14100000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'photo-other@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"14100000-0000-4000-8000-000000000001","role":"authenticated"}', true);

create function pg_temp.task(p_id uuid, p_title text, p_extra jsonb default '{}') returns void language sql as $$
  select public.apply_changes(jsonb_build_array(jsonb_build_object(
    'entity', 'task', 'row_id', p_id, 'edited_at', now() - interval '1 hour', 'source', 'owner',
    'fields', jsonb_build_object('title', p_title, 'raw_input', p_title, 'captured_at', now() - interval '1 hour') || p_extra)));
$$;
create function pg_temp.attach(p_id uuid, p_task uuid, p_file text, p_mime text, p_mode text) returns void language sql as $$
  insert into storage.objects (bucket_id, name) values ('attachments', '14100000-0000-4000-8000-000000000001/' || p_file)
    on conflict do nothing;
  select public.apply_changes(jsonb_build_array(jsonb_build_object(
    'entity', 'task_attachment', 'row_id', p_id, 'edited_at', now(), 'source', 'owner',
    'fields', jsonb_build_object('task_id', p_task, 'file_path', '14100000-0000-4000-8000-000000000001/' || p_file,
                                 'name', p_file, 'mime_type', p_mime, 'size_bytes', 1000, 'read_mode', p_mode))));
$$;

-- --- capture_kind -------------------------------------------------------------------------------

select pg_temp.task('e1410000-0000-4000-8000-000000000001', 'boiler service', '{"capture_kind": "photo"}');
select is((select capture_kind from public.tasks where id = 'e1410000-0000-4000-8000-000000000001'), 'photo',
  'the owner captures a task as a photo');
select public.apply_changes('[{"entity": "task", "row_id": "e1410000-0000-4000-8000-000000000001", "edited_at": "2030-01-01T00:00:00Z",
  "source": "owner", "fields": {"capture_kind": null}}]'::jsonb);
select is((select capture_kind from public.tasks where id = 'e1410000-0000-4000-8000-000000000001'), 'photo',
  'and it never changes after the insert');
select throws_ok(
  $$ select public.apply_changes('[{"entity": "task", "row_id": "e1410000-0000-4000-8000-000000000009", "edited_at": "2027-01-18T09:00:00Z",
       "source": "ai", "fields": {"title": "x", "raw_input": "x", "captured_at": "2027-01-18T09:00:00Z", "capture_kind": "photo"}}]'::jsonb) $$,
  '22023', 'the AI may not set capture_kind', 'the AI may not set capture_kind');
select throws_ok(
  $$ select pg_temp.task('e1410000-0000-4000-8000-000000000009', 'x', '{"capture_kind": "voice"}') $$,
  '22023', 'capture_kind must be photo or null', 'only photo is a capture kind');
select pg_temp.task('e1410000-0000-4000-8000-000000000002', 'Fix the bike');
select is((select capture_kind from public.tasks where id = 'e1410000-0000-4000-8000-000000000002'), null,
  'any other capture has none');

-- --- An attachment that asks to be read -------------------------------------------------------

select pg_temp.attach('a1410000-0000-4000-8000-000000000001', 'e1410000-0000-4000-8000-000000000001', 'p1.jpg', 'image/jpeg', 'new');
select results_eq(
  $$ select task_id, mode, status, attempt::int from public.photo_readings $$,
  $$ values ('e1410000-0000-4000-8000-000000000001'::uuid, 'new', 'queued', 0) $$,
  'an image attachment with read_mode queues one reading, visible to the owner');
select is((select read_mode from public.task_attachments where id = 'a1410000-0000-4000-8000-000000000001'), 'new',
  'the attachment keeps its read mode');
select pg_temp.attach('a1410000-0000-4000-8000-000000000001', 'e1410000-0000-4000-8000-000000000001', 'p1.jpg', 'image/jpeg', 'new');
select is((select count(*)::int from public.photo_readings), 1, 'a replayed attachment queues no second reading');
select pg_temp.attach('a1410000-0000-4000-8000-000000000002', 'e1410000-0000-4000-8000-000000000002', 'plain.jpg', 'image/jpeg', null);
select is((select count(*)::int from public.photo_readings), 1, 'an attachment without read_mode queues none');
select throws_ok(
  $$ select pg_temp.attach('a1410000-0000-4000-8000-000000000003', 'e1410000-0000-4000-8000-000000000002', 'doc.pdf', 'application/pdf', 'add') $$,
  '22023', 'only a JPEG, PNG or WebP photo can be read', 'a non-image refuses read_mode');
select throws_ok(
  $$ select pg_temp.attach('a1410000-0000-4000-8000-000000000003', 'e1410000-0000-4000-8000-000000000002', 'p3.png', 'image/png', 'replace') $$,
  '22023', 'read_mode must be new or add', 'read_mode is new or add');
select pg_temp.attach('a1410000-0000-4000-8000-000000000004', 'e1410000-0000-4000-8000-000000000002', 'p4.webp', 'image/webp', 'add');
select is((select mode from public.photo_readings where attachment_id = 'a1410000-0000-4000-8000-000000000004'), 'add',
  'a photo added to an open task queues an add reading');

-- --- Readings are the owner's to read, never to write -----------------------------------------

select throws_ok(
  $$ insert into public.photo_readings (owner_id, task_id, attachment_id, mode)
     values ('14100000-0000-4000-8000-000000000001', 'e1410000-0000-4000-8000-000000000002', 'a1410000-0000-4000-8000-000000000002', 'add') $$,
  '42501', null, 'the owner cannot queue a reading directly');
select throws_ok($$ update public.photo_readings set status = 'done' $$, '42501', null, 'nor change one');
select ok(not has_function_privilege('authenticated', 'public.claim_photo_reading(uuid, boolean)', 'execute')
          and not has_function_privilege('authenticated', 'public.finish_photo_reading(uuid, text, text, text)', 'execute')
          and not has_function_privilege('authenticated', 'public.apply_photo_reading(uuid, jsonb)', 'execute'),
  'the owner cannot claim, finish or apply readings');
select ok(has_function_privilege('service_role', 'public.claim_photo_reading(uuid, boolean)', 'execute')
          and has_function_privilege('service_role', 'public.finish_photo_reading(uuid, text, text, text)', 'execute')
          and has_function_privilege('service_role', 'public.apply_photo_reading(uuid, jsonb)', 'execute'),
  'the service can');
select throws_ok(
  $$ select public.retry_photo_reading((select id from public.photo_readings where mode = 'new')) $$,
  '55000', null, 'Try again only on a failed reading');

select set_config('request.jwt.claims', '{"sub":"14100000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select is((select count(*)::int from public.photo_readings), 0, 'another user reads none');
select set_config('request.jwt.claims',
  '{"sub":"14100000-0000-4000-8000-000000000001","role":"authenticated","client_id":"tool-1"}', true);
select is((select count(*)::int from public.photo_readings), 0, 'a tool token reads none');

-- --- Claim, stale claim, attempts --------------------------------------------------------------

reset role;
create temp table r_ as
  select (select id from public.photo_readings where mode = 'new') as one,
         (select id from public.photo_readings where mode = 'add') as two;
grant select on r_ to authenticated;

select results_eq(
  $$ select status, attempt::int from public.claim_photo_reading((select one from r_), false) $$,
  $$ values ('running', 1) $$,
  'the device''s call claims its reading');
select is_empty($$ select 1 from public.claim_photo_reading((select one from r_), false) $$,
  'a running reading is not claimed twice');
select results_eq(
  $$ select id from public.claim_photo_reading(null, true) $$,
  $$ select two from r_ $$,
  'the sweep claims the queued ones only');
update public.photo_readings set claimed_at = now() - interval '4 minutes' where id = (select one from r_);
select results_eq(
  $$ select attempt::int from public.claim_photo_reading((select one from r_), false) $$,
  $$ values (2) $$,
  'a reading stuck for 3 minutes is retried once');
update public.photo_readings set claimed_at = now() - interval '4 minutes' where id = (select one from r_);
select is_empty($$ select 1 from public.claim_photo_reading((select one from r_), false) $$,
  'but not a third time');
select public.claim_photo_reading(null, true);
select results_eq(
  $$ select status, error from public.photo_readings where id = (select one from r_) $$,
  $$ values ('failed', 'Reading the photo didn''t finish in time.') $$,
  'the sweep fails a reading stuck on its retry');
select is(public.finish_photo_reading((select one from r_), 'done', null, 'm'), false,
  'a reading that is not running cannot be finished');
select throws_ok($$ select public.finish_photo_reading((select two from r_), 'lost', null, null) $$,
  '22023', null, 'a reading finishes as done, failed or queued only');
select is(public.finish_photo_reading((select two from r_), 'done', null, 'claude-haiku'), true,
  'a running reading finishes done');
select ok((select status = 'done' and finished_at is not null and model = 'claude-haiku'
           from public.photo_readings where id = (select two from r_)),
  'with its finish time and model');

-- --- Try again ----------------------------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"14100000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select throws_ok($$ select public.retry_photo_reading((select one from r_)) $$, 'P0002', null,
  'another user cannot retry the owner''s reading');
select set_config('request.jwt.claims', '{"sub":"14100000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select public.retry_photo_reading((select one from r_));
select results_eq(
  $$ select status, attempt::int, error, finished_at from public.photo_readings where id = (select one from r_) $$,
  $$ values ('queued', 0, null::text, null::timestamptz) $$,
  'Try again queues a failed reading from a fresh start');
reset role;
update public.photo_readings set status = 'failed' where id = (select one from r_);
update public.photo_reading_usage set retries = 10 where owner_id = '14100000-0000-4000-8000-000000000001';
set local role authenticated;
select throws_ok($$ select public.retry_photo_reading((select one from r_)) $$, '54000', null,
  'at most 10 retries a day');
reset role;

-- --- The sweep job ------------------------------------------------------------------------------

select results_eq(
  $$ select schedule, command from cron.job where jobname = 'photo-reading' $$,
  $$ values ('*/5 * * * *', 'select jobs.photo_reading_sweep()') $$,
  'the sweep runs every 5 minutes');
delete from vault.secrets where name in ('kairos_read_photo_url', 'kairos_cron_secret');
delete from public.job_runs;
select jobs.photo_reading_sweep();
select results_eq(
  $$ select status, detail from public.job_runs where job_name = 'photo-reading' and owner_id = '14100000-0000-4000-8000-000000000001' $$,
  $$ values ('failed', 'Not set up: Vault secrets kairos_read_photo_url and kairos_cron_secret are missing') $$,
  'missing Vault secrets give a failed run');

-- --- Review fix F2: a reading whose changes were written is closed as done -----------------------

update public.photo_readings set status = 'running', attempt = 2, error = null, claimed_at = now() - interval '4 minutes'
  where id = (select one from r_);
insert into public.ai_changes (owner_id, row_id, field, before, after, kind, batch_id)
select owner_id, task_id, 'title', '"a"', '"b"', 'applied', id from public.photo_readings where id = (select one from r_);
select public.claim_photo_reading(null, true);
select results_eq(
  $$ select status, error from public.photo_readings where id = (select one from r_) $$,
  $$ values ('done', null::text) $$,
  'the sweep closes a stuck reading as done when its changes were written, not failed');
update public.photo_readings set status = 'queued', attempt = 0 where id = (select one from r_);
select is_empty($$ select 1 from public.claim_photo_reading((select one from r_), false) $$,
  'a reading whose changes were written is not read again');
select is((select status from public.photo_readings where id = (select one from r_)), 'done',
  'it is closed as done instead');

-- --- Review fix F7: guards at the table and at the queue ----------------------------------------

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"14100000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select pg_temp.attach('a1410000-0000-4000-8000-000000000007', 'e1410000-0000-4000-8000-000000000002', 'p7.jpg', 'image/jpeg', 'new');
select is((select mode from public.photo_readings where attachment_id = 'a1410000-0000-4000-8000-000000000007'), 'add',
  'a new reading on a task not captured as a photo is queued as add, so it never touches the title');
reset role;
select throws_ok(
  $$ insert into public.task_attachments (id, owner_id, task_id, file_path, name, mime_type, size_bytes, read_mode)
     values ('a1410000-0000-4000-8000-000000000008', '14100000-0000-4000-8000-000000000001', 'e1410000-0000-4000-8000-000000000002',
             '14100000-0000-4000-8000-000000000001/d.pdf', 'd.pdf', 'application/pdf', 10, 'add') $$,
  '23514', null, 'the table refuses read_mode on a non-image, whoever writes it');

select * from finish();
rollback;
