-- S-28 phase 1: research data (migration 20270111090000_research.sql). The home area and radius
-- sync as the owner's settings; research runs are the owner's to read and nobody's to write
-- directly; start_research checks ownership, the home area, one run per task and the daily cap;
-- a task keeps its newest finished run, the done run before it and the picked run;
-- choose_research_option picks within range and moves the pick; claim_research never hands a
-- run out twice and fails a run that went stale on its retry.
begin;
create extension if not exists pgtap with schema extensions;
select plan(37);

insert into auth.users (id, aud, role, email) values
  ('28000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'rs-owner@example.com'),
  ('28000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'rs-other@example.com');

insert into public.owner_settings (owner_id, field_edited_at, field_source)
values ('28000000-0000-4000-8000-000000000001', '{}', '{}');

insert into public.tasks (id, owner_id, title, raw_input, captured_at, deleted_at, field_edited_at, field_source) values
  ('e2800000-0000-4000-8000-000000000001', '28000000-0000-4000-8000-000000000001', 'Serwis piecyka', 'Serwis piecyka', now(), null, '{}', '{}'),
  ('e2800000-0000-4000-8000-000000000002', '28000000-0000-4000-8000-000000000001', 'Deleted', 'Deleted', now(), now(), '{}', '{}'),
  ('e2800000-0000-4000-8000-000000000003', '28000000-0000-4000-8000-000000000001', 'Buy a kettle', 'Buy a kettle', now(), null, '{}', '{}'),
  ('e2800000-0000-4000-8000-000000000021', '28000000-0000-4000-8000-000000000002', 'Other owner', 'Other owner', now(), null, '{}', '{}');

-- Finishes a run as the task-research function would; options = how many options its result has.
create function pg_temp.finish(p_run uuid, p_status text, p_options int default 3) returns void language sql as $$
  update public.research_runs set
    status = p_status,
    result = case when p_status = 'done'
                  then jsonb_build_object('summary', 's', 'options', (select coalesce(jsonb_agg(jsonb_build_object('name', 'o' || i)), '[]') from generate_series(1, p_options) i))
             end,
    error = case when p_status = 'failed' then 'boom' end
  where id = p_run
$$;

select ok(not has_function_privilege('anon', 'public.start_research(uuid, text, text)', 'execute'), 'anonymous callers cannot start research');
select ok(not has_function_privilege('authenticated', 'public.claim_research(uuid, boolean)', 'execute'), 'the owner cannot claim runs; only the service can');
select ok(has_function_privilege('service_role', 'public.claim_research(uuid, boolean)', 'execute'), 'the service can claim runs');
select is((select schedule from cron.job where jobname = 'research-sweep'), '*/5 * * * *', 'the research sweep runs every 5 minutes');

-- --- Settings ----------------------------------------------------------------------------------

select set_config('request.jwt.claims', '{"sub":"28000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;

select throws_ok(
  $$ select public.start_research('e2800000-0000-4000-8000-000000000001', 'nearby', null) $$,
  '22023', 'Set your home area in Account to research nearby places.', 'nearby research needs a home area'
);

select public.apply_changes('[{"id": "c2800000-0000-4000-8000-0000000000a1", "entity": "setting", "row_id": "28000000-0000-4000-8000-000000000001",
  "edited_at": "2027-01-01T10:00:00Z", "source": "owner", "fields": {"home_area": "  Kraków,   Podgórze ", "research_radius_km": 10}}]'::jsonb);
select results_eq(
  $$ select home_area, research_radius_km::int from public.owner_settings where owner_id = '28000000-0000-4000-8000-000000000001' $$,
  $$ values ('Kraków, Podgórze', 10) $$,
  'the home area (tidied) and radius sync as settings'
);
select throws_ok(
  $$ select public.apply_changes('[{"id": "c2800000-0000-4000-8000-0000000000a2", "entity": "setting", "row_id": "28000000-0000-4000-8000-000000000001",
       "edited_at": "2027-01-01T11:00:00Z", "source": "ai", "fields": {"home_area": "Gdańsk"}}]'::jsonb) $$,
  '22023', 'the AI may not change the home area', 'the AI never sets the home area'
);
select throws_ok(
  $$ select public.apply_changes('[{"id": "c2800000-0000-4000-8000-0000000000a3", "entity": "setting", "row_id": "28000000-0000-4000-8000-000000000001",
       "edited_at": "2027-01-01T11:00:00Z", "source": "owner", "fields": {"research_radius_km": 30}}]'::jsonb) $$,
  '22023', 'research_radius_km must be 10, 25 or 50', 'only 10, 25 or 50 km'
);
select throws_ok(
  format($$ select public.apply_changes('[{"id": "c2800000-0000-4000-8000-0000000000a4", "entity": "setting", "row_id": "28000000-0000-4000-8000-000000000001",
       "edited_at": "2027-01-01T11:00:00Z", "source": "owner", "fields": {"home_area": "%s"}}]'::jsonb) $$, repeat('x', 121)),
  '22023', 'home_area must be at most 120 characters', 'a home area over 120 characters is refused'
);
select public.apply_changes('[{"id": "c2800000-0000-4000-8000-0000000000a5", "entity": "setting", "row_id": "28000000-0000-4000-8000-000000000001",
  "edited_at": "2027-01-01T12:00:00Z", "source": "owner", "fields": {"home_area": "   "}}]'::jsonb);
select is((select home_area from public.owner_settings where owner_id = '28000000-0000-4000-8000-000000000001'), null, 'a blank home area clears it');
select public.apply_changes('[{"id": "c2800000-0000-4000-8000-0000000000a6", "entity": "setting", "row_id": "28000000-0000-4000-8000-000000000001",
  "edited_at": "2027-01-01T13:00:00Z", "source": "owner", "fields": {"home_area": "Kraków, Podgórze"}}]'::jsonb);

-- --- Starting ----------------------------------------------------------------------------------

select throws_ok(
  $$ select public.start_research('e2800000-0000-4000-8000-000000000021', 'topic', null) $$,
  'P0002', 'no such task', 'another owner''s task cannot be researched'
);
select throws_ok(
  $$ select public.start_research('e2800000-0000-4000-8000-000000000002', 'topic', null) $$,
  'P0002', 'no such task', 'a deleted task cannot be researched'
);
select throws_ok(
  $$ select public.start_research('e2800000-0000-4000-8000-000000000001', 'flights', null) $$,
  '22023', null, 'an unknown kind is refused'
);

create temp table runs_ (name text primary key, id uuid) on commit drop;
grant all on runs_ to authenticated;
insert into runs_ select 'boiler', public.start_research('e2800000-0000-4000-8000-000000000001', 'nearby', '  certified   gas fitter ');
select results_eq(
  $$ select kind, query, status, attempt::int from public.research_runs where id = (select id from runs_ where name = 'boiler') $$,
  $$ values ('nearby', 'certified gas fitter', 'queued', 0) $$,
  'a run is queued with the tidied hint'
);
select throws_ok(
  $$ select public.start_research('e2800000-0000-4000-8000-000000000001', 'topic', null) $$,
  '55000', 'This task is already being researched.', 'one run at a time per task'
);
select throws_ok(
  $$ insert into public.research_runs (owner_id, task_id, kind) values ('28000000-0000-4000-8000-000000000001', 'e2800000-0000-4000-8000-000000000003', 'topic') $$,
  '42501', null, 'the owner cannot insert runs directly'
);
select throws_ok(
  $$ update public.research_runs set status = 'done' $$,
  '42501', null, 'the owner cannot update runs directly'
);
select throws_ok(
  $$ delete from public.research_runs $$,
  '42501', null, 'the owner cannot delete runs directly'
);
select is((select runs::int from public.research_usage where owner_id = '28000000-0000-4000-8000-000000000001'), 1, 'the started run counts toward today''s cap');

select set_config('request.jwt.claims', '{"sub":"28000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
select is_empty($$ select 1 from public.research_runs $$, 'another owner sees none of the runs');
select is_empty($$ select 1 from public.research_usage $$, 'nor the usage');

-- --- Claiming (as the service) -----------------------------------------------------------------

reset role;
select results_eq(
  $$ select status, attempt::int from public.claim_research((select id from runs_ where name = 'boiler'), false) $$,
  $$ values ('running', 1) $$,
  'the device call claims its queued run'
);
select is_empty(
  $$ select 1 from public.claim_research((select id from runs_ where name = 'boiler'), true) $$,
  'a run being worked on is not handed out again, not even to the sweep'
);
update public.research_runs set claimed_at = now() - interval '4 minutes' where id = (select id from runs_ where name = 'boiler');
select results_eq(
  $$ select status, attempt::int from public.claim_research(null, true) $$,
  $$ values ('running', 2) $$,
  'the sweep retries a run stuck for 3 minutes, once'
);
update public.research_runs set claimed_at = now() - interval '4 minutes' where id = (select id from runs_ where name = 'boiler');
select is_empty($$ select 1 from public.claim_research(null, true) $$, 'a run stuck on its retry is not retried again');
select results_eq(
  $$ select status, error, finished_at is not null from public.research_runs where id = (select id from runs_ where name = 'boiler') $$,
  $$ values ('failed', 'Research didn''t finish in time.', true) $$,
  'it is failed with a reason and a finish time'
);

-- --- Retention and picking (the kettle task) ---------------------------------------------------

-- Run a, b, c, one after another, each done.
select set_config('request.jwt.claims', '{"sub":"28000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
insert into runs_ select 'a', public.start_research('e2800000-0000-4000-8000-000000000003', 'products', null);
reset role;
select pg_temp.finish((select id from runs_ where name = 'a'), 'done');
select set_config('request.jwt.claims', '{"sub":"28000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
insert into runs_ select 'b', public.start_research('e2800000-0000-4000-8000-000000000003', 'products', null);
reset role;
select pg_temp.finish((select id from runs_ where name = 'b'), 'done');
select set_config('request.jwt.claims', '{"sub":"28000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
insert into runs_ select 'c', public.start_research('e2800000-0000-4000-8000-000000000003', 'products', null);
reset role;
select pg_temp.finish((select id from runs_ where name = 'c'), 'done', 2);
select results_eq(
  $$ select n.name from public.research_runs r join runs_ n on n.id = r.id where r.task_id = 'e2800000-0000-4000-8000-000000000003' order by r.created_at $$,
  $$ values ('b'), ('c') $$,
  'a third finished run deletes the oldest: the current and earlier results stay'
);

select set_config('request.jwt.claims', '{"sub":"28000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select throws_ok(
  $$ select public.choose_research_option((select id from runs_ where name = 'c'), 2::smallint) $$,
  '22023', null, 'a pick past the last option is refused'
);
select public.choose_research_option((select id from runs_ where name = 'b'), 0::smallint);
select public.choose_research_option((select id from runs_ where name = 'c'), 1::smallint);
select results_eq(
  $$ select n.name, r.chosen_index::int from public.research_runs r join runs_ n on n.id = r.id
     where r.task_id = 'e2800000-0000-4000-8000-000000000003' order by r.created_at $$,
  $$ values ('b', null::int), ('c', 1) $$,
  'picking on one run moves the pick off the other'
);
select public.choose_research_option((select id from runs_ where name = 'c'), null);
select is((select chosen_index from public.research_runs where id = (select id from runs_ where name = 'c')), null, 'Unpick clears it');

-- With b picked, two more runs: d done, then e failed. b is kept for its pick, d as the earlier
-- results behind the failed e; c goes.
select public.choose_research_option((select id from runs_ where name = 'b'), 2::smallint);
insert into runs_ select 'd', public.start_research('e2800000-0000-4000-8000-000000000003', 'products', null);
reset role;
select pg_temp.finish((select id from runs_ where name = 'd'), 'done');
select set_config('request.jwt.claims', '{"sub":"28000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
insert into runs_ select 'e', public.start_research('e2800000-0000-4000-8000-000000000003', 'products', null);
reset role;
select pg_temp.finish((select id from runs_ where name = 'e'), 'failed');
select results_eq(
  $$ select n.name from public.research_runs r join runs_ n on n.id = r.id where r.task_id = 'e2800000-0000-4000-8000-000000000003' order by r.created_at $$,
  $$ values ('b'), ('d'), ('e') $$,
  'the picked run is kept, and a failed re-run never pushes out the earlier results'
);

select set_config('request.jwt.claims', '{"sub":"28000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
insert into runs_ select 'f', public.start_research('e2800000-0000-4000-8000-000000000003', 'topic', null);
reset role;
update public.research_runs set status = 'done', result = '{"summary": "s", "writeUp": "w", "sources": []}' where id = (select id from runs_ where name = 'f');
select set_config('request.jwt.claims', '{"sub":"28000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select throws_ok(
  $$ select public.choose_research_option((select id from runs_ where name = 'f'), 0::smallint) $$,
  '22023', null, 'a topic write-up has no options to pick'
);
select throws_ok(
  $$ select public.choose_research_option((select id from runs_ where name = 'e'), 0::smallint) $$,
  'P0002', null, 'a failed run cannot be picked from'
);
select set_config('request.jwt.claims', '{"sub":"28000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
select throws_ok(
  $$ select public.choose_research_option((select id from runs_ where name = 'd'), 0::smallint) $$,
  'P0002', null, 'another owner cannot pick on the owner''s run'
);

-- --- The daily cap -----------------------------------------------------------------------------

reset role;
update public.research_usage set runs = 20 where owner_id = '28000000-0000-4000-8000-000000000001';
select set_config('request.jwt.claims', '{"sub":"28000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select throws_ok(
  $$ select public.start_research('e2800000-0000-4000-8000-000000000001', 'topic', null) $$,
  '54000', 'Today''s 20 research runs are used up. Research again tomorrow.', 'the 21st run of the day is refused'
);
select is((select runs::int from public.research_usage where owner_id = '28000000-0000-4000-8000-000000000001'), 20, 'and a refused run is not counted');
select is_empty(
  $$ select 1 from public.research_runs where task_id = 'e2800000-0000-4000-8000-000000000001' and status = 'queued' $$,
  'nor queued'
);

select * from finish();
rollback;
