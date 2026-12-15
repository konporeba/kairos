-- Owner-only access to job_runs: the owner reads their runs; another user and anon see nothing;
-- nobody can write through the API roles (only the job runner's direct connection writes).
begin;
create extension if not exists pgtap with schema extensions;
select plan(15);

insert into auth.users (id, aud, role, email)
values
  ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'test-owner@example.com'),
  ('22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'test-other@example.com');
insert into public.job_runs (owner_id, job_name, status, detail, started_at)
values
  ('11111111-1111-4111-8111-111111111111', 'nightly-backup', 'ok', null, now() - interval '5 minutes'),
  ('22222222-2222-4222-8222-222222222222', 'nightly-backup', 'failed', 'dump', now() - interval '5 minutes');

-- (a) owner
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

select results_eq(
  $$ select owner_id::text, status from public.job_runs $$,
  $$ values ('11111111-1111-4111-8111-111111111111', 'ok') $$,
  'owner sees exactly their own runs'
);

select throws_ok(
  $$ insert into public.job_runs (owner_id, job_name, status, started_at)
     values ('11111111-1111-4111-8111-111111111111', 'nightly-backup', 'ok', now()) $$,
  '42501',
  null,
  'owner cannot insert runs through the API'
);

select lives_ok(
  $$ update public.job_runs set status = 'failed' $$,
  'owner update statement runs'
);
select lives_ok(
  $$ delete from public.job_runs $$,
  'owner delete statement runs'
);

-- (b) another authenticated user
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);

select is_empty(
  $$ select 1 from public.job_runs where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  'another user sees none of the owner''s runs'
);

select results_eq(
  $$ select owner_id::text, status from public.job_runs $$,
  $$ values ('22222222-2222-4222-8222-222222222222', 'failed') $$,
  'another user sees only runs stored under their own id'
);

select throws_ok(
  $$ insert into public.job_runs (owner_id, job_name, status, started_at)
     values ('11111111-1111-4111-8111-111111111111', 'nightly-backup', 'failed', now()) $$,
  '42501',
  null,
  'another user cannot insert a run for the owner'
);

select lives_ok(
  $$ update public.job_runs set status = 'failed', detail = 'tampered'
     where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  'another user update statement runs'
);
select lives_ok(
  $$ delete from public.job_runs where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  'another user delete statement runs'
);

-- (c) anon
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);

select is_empty(
  $$ select 1 from public.job_runs $$,
  'anon sees no runs'
);

select throws_ok(
  $$ insert into public.job_runs (owner_id, job_name, status, started_at)
     values ('11111111-1111-4111-8111-111111111111', 'nightly-backup', 'ok', now()) $$,
  '42501',
  null,
  'anon cannot insert a run'
);

select lives_ok(
  $$ update public.job_runs set status = 'failed', detail = 'tampered' $$,
  'anon update statement runs'
);
select lives_ok(
  $$ delete from public.job_runs $$,
  'anon delete statement runs'
);

-- (d) back as the database owner: no update or delete above (owner, another user, anon) changed
-- anything.
reset role;

select is(
  (select status from public.job_runs where owner_id = '11111111-1111-4111-8111-111111111111'),
  'ok',
  'no update through the API changed the owner''s run'
);

select is(
  (select count(*)::int from public.job_runs
   where owner_id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222')),
  2,
  'no run was deleted through the API'
);

select * from finish();
rollback;
