-- S-15 phase 5: the attachment clean-up job (migration 20270117120000). The job reports missing
-- Vault secrets as a failed run; the facts show when each row went away (removed or its task
-- deleted) and every file in the bucket; marking purges rows; only the server may call them.
begin;
create extension if not exists pgtap with schema extensions;
select plan(11);

insert into auth.users (id, aud, role, email) values
  ('1a000000-0000-4000-8000-0000000000e1', 'authenticated', 'authenticated', 'purge-owner@example.com');

insert into public.tasks (id, owner_id, title, raw_input, captured_at, deleted_at) values
  ('ea150000-0000-4000-8000-000000000001', '1a000000-0000-4000-8000-0000000000e1', 'kept', 'kept', now(), null),
  ('ea150000-0000-4000-8000-000000000002', '1a000000-0000-4000-8000-0000000000e1', 'deleted', 'deleted', now(), '2027-01-02T10:00:00Z');

insert into storage.objects (bucket_id, name, owner_id) values
  ('attachments', '1a000000-0000-4000-8000-0000000000e1/live.pdf', '1a000000-0000-4000-8000-0000000000e1'),
  ('attachments', '1a000000-0000-4000-8000-0000000000e1/removed.pdf', '1a000000-0000-4000-8000-0000000000e1'),
  ('attachments', '1a000000-0000-4000-8000-0000000000e1/of-deleted.pdf', '1a000000-0000-4000-8000-0000000000e1');

insert into public.task_attachments (id, owner_id, task_id, file_path, name, mime_type, size_bytes, removed_at) values
  ('ab150000-0000-4000-8000-000000000001', '1a000000-0000-4000-8000-0000000000e1', 'ea150000-0000-4000-8000-000000000001',
   '1a000000-0000-4000-8000-0000000000e1/live.pdf', 'live.pdf', 'application/pdf', 10, null),
  ('ab150000-0000-4000-8000-000000000002', '1a000000-0000-4000-8000-0000000000e1', 'ea150000-0000-4000-8000-000000000001',
   '1a000000-0000-4000-8000-0000000000e1/removed.pdf', 'removed.pdf', 'application/pdf', 10, '2027-01-01T10:00:00Z'),
  ('ab150000-0000-4000-8000-000000000003', '1a000000-0000-4000-8000-0000000000e1', 'ea150000-0000-4000-8000-000000000002',
   '1a000000-0000-4000-8000-0000000000e1/of-deleted.pdf', 'of-deleted.pdf', 'application/pdf', 10, null);

-- Facts: each unpurged row with when it went away.
select results_eq(
  $$ select r ->> 'file_path', (r ->> 'gone_at')::timestamptz
     from jsonb_array_elements(public.attachment_purge_facts() -> 'rows') r
     where r ->> 'file_path' like '1a000000-0000-4000-8000-0000000000e1/%' order by 1 $$,
  $$ values ('1a000000-0000-4000-8000-0000000000e1/live.pdf', null::timestamptz),
            ('1a000000-0000-4000-8000-0000000000e1/of-deleted.pdf', '2027-01-02T10:00:00Z'::timestamptz),
            ('1a000000-0000-4000-8000-0000000000e1/removed.pdf', '2027-01-01T10:00:00Z'::timestamptz) $$,
  'facts give each row''s file and when it was removed or its task deleted');
select ok((select (public.attachment_purge_facts() -> 'owners') @> '["1a000000-0000-4000-8000-0000000000e1"]'::jsonb), 'facts list the owners');
select is(
  (select count(*)::int from jsonb_array_elements(public.attachment_purge_facts() -> 'objects') o
   where o ->> 'name' like '1a000000-0000-4000-8000-0000000000e1/%'),
  3, 'facts list the files in the bucket');

-- Marking: only the named files' rows, once.
select is(public.attachment_mark_purged(array['1a000000-0000-4000-8000-0000000000e1/removed.pdf']), 1, 'marks the rows of a deleted file');
select ok((select purged_at is not null from public.task_attachments where id = 'ab150000-0000-4000-8000-000000000002'), 'the row is purged');
select is((select count(*)::int from public.task_attachments where purged_at is not null), 1, 'other rows are untouched');
select is(public.attachment_mark_purged(array['1a000000-0000-4000-8000-0000000000e1/removed.pdf']), 0, 'marking again changes nothing');
select ok(
  not exists (select 1 from jsonb_array_elements(public.attachment_purge_facts() -> 'rows') r where r ->> 'file_path' like '%/removed.pdf'),
  'purged rows leave the facts');

-- The job: missing set-up is a failed run.
delete from vault.secrets where name in ('kairos_attachments_purge_url', 'kairos_cron_secret');
delete from public.job_runs;
select jobs.attachments_purge();
select results_eq(
  $$ select status, detail from public.job_runs where job_name = 'attachments-purge' and owner_id = '1a000000-0000-4000-8000-0000000000e1' $$,
  $$ values ('failed', 'Not set up: Vault secrets kairos_attachments_purge_url and kairos_cron_secret are missing') $$,
  'missing Vault secrets are reported');

-- Only the server may read the facts or mark rows.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1a000000-0000-4000-8000-0000000000e1","role":"authenticated"}', true);
select throws_ok($$ select public.attachment_purge_facts() $$, '42501', null, 'the owner cannot read the purge facts');
select throws_ok($$ select public.attachment_mark_purged(array['x']) $$, '42501', null, 'the owner cannot mark rows purged');
reset role;

select * from finish();
rollback;
