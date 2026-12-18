-- S-04 phase 2: claiming tasks for an AI sort run, finishing it, and the 5-minute sweep job.
begin;
create extension if not exists pgtap with schema extensions;
select plan(20);

insert into auth.users (id, aud, role, email) values
  ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'test-owner@example.com'),
  ('22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'other@example.com');

-- Columns and grants.
select has_column('public', 'tasks', 'ai_sorted_at', 'tasks.ai_sorted_at exists');
select has_column('public', 'tasks', 'ai_sort_attempts', 'tasks.ai_sort_attempts exists');
select ok(not has_function_privilege('authenticated', 'public.claim_ai_sort(uuid, uuid[], boolean, integer)', 'EXECUTE'),
  'only the server may claim tasks');
select ok(not has_function_privilege('authenticated', 'public.finish_ai_sort(uuid, uuid, boolean)', 'EXECUTE'),
  'only the server may mark tasks sorted');
select ok(not has_function_privilege('authenticated', 'jobs.ai_sort_sweep()', 'EXECUTE'), 'the owner cannot run the sweep');

-- Three captures by the owner, one by someone else.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
select public.apply_changes('[
  {"id": "c8000000-0000-4000-8000-000000000001", "entity": "task", "row_id": "e8000000-0000-4000-8000-000000000001",
   "edited_at": "2026-12-17T09:00:00Z", "source": "owner",
   "fields": {"title": "first", "raw_input": "first", "captured_at": "2026-12-17T09:00:00Z"}},
  {"id": "c8000000-0000-4000-8000-000000000002", "entity": "task", "row_id": "e8000000-0000-4000-8000-000000000002",
   "edited_at": "2026-12-17T09:01:00Z", "source": "owner",
   "fields": {"title": "second", "raw_input": "second", "captured_at": "2026-12-17T09:01:00Z"}},
  {"id": "c8000000-0000-4000-8000-000000000003", "entity": "task", "row_id": "e8000000-0000-4000-8000-000000000003",
   "edited_at": "2026-12-17T09:02:00Z", "source": "owner",
   "fields": {"title": "done already", "raw_input": "done already", "captured_at": "2026-12-17T09:02:00Z",
              "completed_at": "2026-12-17T09:03:00Z"}}
]'::jsonb);
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);
select public.apply_changes('[
  {"id": "c8000000-0000-4000-8000-000000000009", "entity": "task", "row_id": "e8000000-0000-4000-8000-000000000009",
   "edited_at": "2026-12-17T08:00:00Z", "source": "owner",
   "fields": {"title": "not yours", "raw_input": "not yours", "captured_at": "2026-12-17T08:00:00Z"}}
]'::jsonb);
reset role;

select is((select count(*)::int from public.tasks where ai_sorted_at is null and owner_id = '11111111-1111-4111-8111-111111111111'),
  3, 'new captures start unsorted');

-- The sweep claims the oldest open unsorted task of this owner only.
select results_eq(
  $$ select id::text, ai_sort_attempts from public.claim_ai_sort('11111111-1111-4111-8111-111111111111', null, false, 1) $$,
  $$ values ('e8000000-0000-4000-8000-000000000001', 1) $$,
  'the sweep claims the oldest unsorted task, counting the attempt');

select results_eq(
  $$ select id::text from public.claim_ai_sort('11111111-1111-4111-8111-111111111111', null, false, 20) $$,
  $$ values ('e8000000-0000-4000-8000-000000000002') $$,
  'a task claimed in the last 2 minutes is skipped, completed tasks are not sorted');

select is(
  (select count(*)::int from public.claim_ai_sort('11111111-1111-4111-8111-111111111111',
     array['e8000000-0000-4000-8000-000000000009']::uuid[], true, 5)),
  0, 'another owner''s task is never claimed, even when forced');

-- Finishing: ok marks sorted; a failure leaves it for the sweep.
select lives_ok($$ select public.finish_ai_sort('11111111-1111-4111-8111-111111111111', 'e8000000-0000-4000-8000-000000000001', true) $$,
  'finish (ok) runs');
select lives_ok($$ select public.finish_ai_sort('11111111-1111-4111-8111-111111111111', 'e8000000-0000-4000-8000-000000000002', false) $$,
  'finish (failed) runs');
select results_eq(
  $$ select id::text, ai_sorted_at is not null, ai_sort_started_at is null from public.tasks
     where id in ('e8000000-0000-4000-8000-000000000001', 'e8000000-0000-4000-8000-000000000002') order by id $$,
  $$ values ('e8000000-0000-4000-8000-000000000001', true, true), ('e8000000-0000-4000-8000-000000000002', false, true) $$,
  'a sorted task is marked; a failed one is released and stays unsorted');

select results_eq(
  $$ select id::text, ai_sort_attempts from public.claim_ai_sort('11111111-1111-4111-8111-111111111111', null, false, 20) $$,
  $$ values ('e8000000-0000-4000-8000-000000000002', 2) $$,
  'the failed task is retried; the sorted one is not');
select public.finish_ai_sort('11111111-1111-4111-8111-111111111111', 'e8000000-0000-4000-8000-000000000002', false);

-- After 5 attempts the sweep gives up; "Sort with AI" (force) still works.
update public.tasks set ai_sort_attempts = 5 where id = 'e8000000-0000-4000-8000-000000000002';
select is((select count(*)::int from public.claim_ai_sort('11111111-1111-4111-8111-111111111111', null, false, 20)),
  0, 'the sweep stops after 5 attempts');
select results_eq(
  $$ select id::text from public.claim_ai_sort('11111111-1111-4111-8111-111111111111',
       array['e8000000-0000-4000-8000-000000000001', 'e8000000-0000-4000-8000-000000000002']::uuid[], true, 5) order by id $$,
  $$ values ('e8000000-0000-4000-8000-000000000001'), ('e8000000-0000-4000-8000-000000000002') $$,
  'force re-sorts sorted and given-up tasks');

-- The sweep job.
select results_eq(
  $$ select schedule, command from cron.job where jobname = 'ai-sort-sweep' $$,
  $$ values ('*/5 * * * *', 'select jobs.ai_sort_sweep()') $$,
  'ai-sort-sweep runs every 5 minutes');

-- Set up (Vault holds the URL and cron secret): the job posts to the function.
delete from vault.secrets where name in ('kairos_ai_sort_url', 'kairos_cron_secret');
select vault.create_secret('http://example.invalid/functions/v1/ai-sort', 'kairos_ai_sort_url');
select vault.create_secret('test-cron-secret', 'kairos_cron_secret');
select lives_ok($$ select jobs.ai_sort_sweep() $$, 'the sweep runs');
select ok(
  exists (select 1 from net.http_request_queue
          where url = 'http://example.invalid/functions/v1/ai-sort' and headers ->> 'x-kairos-cron' = 'test-cron-secret'),
  'the sweep posts to the function with the cron secret');

-- Not set up: every owner sees a failed run instead of silence.
delete from vault.secrets where name in ('kairos_ai_sort_url', 'kairos_cron_secret');
select jobs.ai_sort_sweep();
select is(
  (select count(*)::int from public.job_runs
   where job_name = 'ai-sort-sweep' and status = 'failed' and detail like 'Not set up%'
     and owner_id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222')),
  2, 'without the Vault secrets the sweep records a failed run for each owner');

-- Old sweep runs are pruned.
insert into public.job_runs (owner_id, job_name, status, started_at, finished_at)
values ('11111111-1111-4111-8111-111111111111', 'ai-sort-sweep', 'ok', now() - interval '20 days', now() - interval '20 days');
select jobs.ai_sort_sweep();
select is(
  (select count(*)::int from public.job_runs where job_name = 'ai-sort-sweep' and finished_at < now() - interval '14 days'),
  0, 'sweep runs older than two weeks are deleted');

select * from finish();
rollback;
