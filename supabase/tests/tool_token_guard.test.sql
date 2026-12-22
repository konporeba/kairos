-- S-18 phase 1: an AI tool's OAuth token (a JWT with a client_id claim) reaches data only
-- through kairos-mcp (migration 20270113090000). Every table in public carries the restrictive
-- "no tool tokens" policy (a new table without it fails here); PostgREST runs the pre-request
-- check; with a tool token the owner's rows are invisible and every write is refused; without
-- one the owner reads and writes as before.
begin;
create extension if not exists pgtap with schema extensions;
select plan(13);

select is_empty(
  $$ select t.tablename from pg_tables t
     where t.schemaname = 'public'
       and not exists (select 1 from pg_policies p
                       where p.schemaname = 'public' and p.tablename = t.tablename
                         and p.policyname = 'no tool tokens' and p.permissive = 'RESTRICTIVE') $$,
  'every table in public has the restrictive "no tool tokens" policy');
select isnt_empty(
  $$ select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
       and policyname = 'no tool tokens' and permissive = 'RESTRICTIVE' $$,
  'storage objects have it too');
select isnt_empty(
  $$ select 1 from pg_roles where rolname = 'authenticator' and 'pgrst.db_pre_request=sync.check_request' = any (rolconfig) $$,
  'PostgREST runs the tool-token check before every request');

-- PostgREST runs the check as the request's role: each role it serves must be able to call it,
-- or every request of that role fails (the edge functions use service_role).
select lives_ok($$ set local role anon; select sync.check_request(); $$, 'anon requests pass the check');
reset role;
select lives_ok($$ set local role service_role; select sync.check_request(); $$, 'service role requests (edge functions) pass the check');
reset role;
select ok(has_schema_privilege('service_role', 'sync', 'usage') and has_function_privilege('service_role', 'sync.check_request()', 'execute'),
  'the service role can reach the check');

insert into auth.users (id, aud, role, email) values
  ('1c000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'tg-owner@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1c000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select public.apply_changes('[{"id": "c2000000-0000-4000-8000-000000000001", "entity": "task",
  "row_id": "e2000000-0000-4000-8000-000000000001", "edited_at": "2027-01-10T09:00:00Z", "source": "owner",
  "fields": {"title": "a", "raw_input": "a", "captured_at": "2027-01-10T09:00:00Z"}}]'::jsonb);
select is((select count(*)::int from public.tasks), 1, 'the owner''s own session reads their task');
select lives_ok($$ select sync.check_request() $$, 'the pre-request check lets the owner''s session through');

-- The same owner, through an AI tool's token.
select set_config('request.jwt.claims',
  '{"sub":"1c000000-0000-4000-8000-000000000001","role":"authenticated","client_id":"tool-1"}', true);
select throws_ok($$ select sync.check_request() $$, '42501', null, 'the pre-request check refuses a tool token');
select is((select count(*)::int from public.tasks), 0, 'a tool token sees no rows');
select throws_ok(
  $$ select public.apply_changes('[{"id": "c2000000-0000-4000-8000-000000000002", "entity": "task",
       "row_id": "e2000000-0000-4000-8000-000000000002", "edited_at": "2027-01-10T10:00:00Z", "source": "owner",
       "fields": {"title": "b", "raw_input": "b", "captured_at": "2027-01-10T10:00:00Z"}}]'::jsonb) $$,
  '42501', null, 'a tool token cannot create a task through the sync path');
select is((select count(*)::int from public.agent_clients), 0, 'nor read the tools table');

-- An empty client_id is not a tool token.
select set_config('request.jwt.claims',
  '{"sub":"1c000000-0000-4000-8000-000000000001","role":"authenticated","client_id":""}', true);
select is((select count(*)::int from public.tasks), 1, 'an empty client_id claim is the owner''s own session');

select * from finish();
rollback;
