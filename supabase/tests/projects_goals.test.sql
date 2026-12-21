-- S-25: projects and goals. Owner-only (RLS and column grants), merged per field through
-- apply_changes, never by the AI; projects.last_completed_at follows the project's tasks.
begin;
create extension if not exists pgtap with schema extensions;
select plan(35);

insert into auth.users (id, aud, role, email)
values
  ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'test-owner@example.com'),
  ('22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'test-other@example.com');

-- One change, as the device sends it.
create function pg_temp.change(entity text, row_id text, fields jsonb, edited_at text default '2026-12-21T09:00:00Z', source text default 'owner')
returns jsonb language sql as $$
  select public.apply_changes(jsonb_build_array(jsonb_build_object(
    'id', gen_random_uuid(), 'entity', entity, 'row_id', row_id, 'edited_at', edited_at, 'source', source, 'fields', fields)))
$$;
create function pg_temp.new_task(row_id text, extra jsonb default '{}')
returns jsonb language sql as $$
  select pg_temp.change('task', row_id, '{"title": "T", "raw_input": "T", "captured_at": "2026-12-21T09:00:00Z"}'::jsonb || extra)
$$;
-- When a project's last task was completed, in UTC.
create function pg_temp.last_done(project uuid)
returns text language sql as $$
  select to_char(p.last_completed_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI') from public.projects p where p.id = project
$$;

select ok((select relrowsecurity from pg_class where oid = 'public.projects'::regclass), 'projects has RLS');
select ok((select relrowsecurity from pg_class where oid = 'public.goals'::regclass), 'goals has RLS');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

-- One batch, the task first (already completed), then its project, then the goal.
select is(
  (select jsonb_build_array(jsonb_array_length(r -> 'task'), jsonb_array_length(r -> 'project'), jsonb_array_length(r -> 'goal'))
   from public.apply_changes('[
     {"id": "c0000000-0000-4000-8000-000000000001", "entity": "task", "row_id": "a1000000-0000-4000-8000-000000000001",
      "edited_at": "2026-12-21T09:00:00Z", "source": "owner",
      "fields": {"title": "Pack", "raw_input": "Pack", "captured_at": "2026-12-21T08:00:00Z",
                 "completed_at": "2026-12-21T09:00:00Z", "project_id": "b1000000-0000-4000-8000-000000000001"}},
     {"id": "c0000000-0000-4000-8000-000000000002", "entity": "project", "row_id": "b1000000-0000-4000-8000-000000000001",
      "edited_at": "2026-12-21T09:00:00Z", "source": "owner",
      "fields": {"name": "  Office move ", "goal_id": "d1000000-0000-4000-8000-000000000001", "deadline_on": "2027-01-29",
                 "started_at": "2026-12-20T09:00:00Z"}},
     {"id": "c0000000-0000-4000-8000-000000000003", "entity": "goal", "row_id": "d1000000-0000-4000-8000-000000000001",
      "edited_at": "2026-12-21T09:00:00Z", "source": "owner", "fields": {"name": "New office", "target_on": "2027-06-30"}}
   ]'::jsonb) as r),
  '[1, 1, 1]'::jsonb, 'a task, its project and its goal arrive in one batch, in any order'
);
select results_eq(
  $$ select p.name, p.deadline_on, g.name, g.target_on, p.owner_id from public.projects p join public.goals g on g.id = p.goal_id $$,
  $$ values ('Office move', '2027-01-29'::date, 'New office', '2027-06-30'::date, '11111111-1111-4111-8111-111111111111'::uuid) $$,
  'the project is in the goal; names are trimmed'
);
select is(pg_temp.last_done('b1000000-0000-4000-8000-000000000001'), '2026-12-21 09:00', 'a completion that arrived before the project counts');

-- Merging.
select lives_ok(
  $$ select pg_temp.change('project', 'b1000000-0000-4000-8000-000000000001', '{"name": "  ", "deadline_on": "2027-02-05"}', '2026-12-21T10:00:00Z') $$,
  'a blank name is not refused'
);
select results_eq(
  $$ select name, deadline_on from public.projects where id = 'b1000000-0000-4000-8000-000000000001' $$,
  $$ values ('Office move', '2027-02-05'::date) $$, 'it keeps the name; the other field applies'
);
select lives_ok(
  $$ select pg_temp.change('project', 'b1000000-0000-4000-8000-000000000001', '{"name": "Move", "deadline_on": "2027-03-01"}', '2026-12-21T09:30:00Z') $$,
  'an edit made before that is accepted'
);
select results_eq(
  $$ select name, deadline_on from public.projects where id = 'b1000000-0000-4000-8000-000000000001' $$,
  $$ values ('Move', '2027-02-05'::date) $$, 'and merges per field: the later deadline edit stays'
);
select is(
  pg_temp.change('project', 'b1000000-0000-4000-8000-000000000002', '{"name": "Website"}', '2026-12-21T09:15:00Z') #>> '{project,0,started_at}',
  to_jsonb('2026-12-21T09:15:00Z'::timestamptz) #>> '{}', 'a project without a start starts when it was created'
);
select throws_ok(
  $$ select pg_temp.change('project', 'b1000000-0000-4000-8000-000000000003', '{"deadline_on": "2027-01-01"}') $$,
  '22023', 'a new project needs a name', 'a new project needs a name'
);
select throws_ok(
  $$ select pg_temp.change('project', 'b1000000-0000-4000-8000-000000000001', '{"last_completed_at": "2020-01-01T00:00:00Z"}') $$,
  '22023', null, 'the last completion is not a field a change can set'
);

-- The AI.
select throws_ok(
  $$ select pg_temp.change('project', 'b1000000-0000-4000-8000-000000000001', '{"name": "X"}', '2026-12-22T09:00:00Z', 'ai') $$,
  '22023', 'the AI may not change projects', 'the AI cannot change a project'
);
select throws_ok(
  $$ select pg_temp.change('goal', 'd1000000-0000-4000-8000-000000000001', '{"name": "X"}', '2026-12-22T09:00:00Z', 'ai') $$,
  '22023', 'the AI may not change goals', 'the AI cannot change a goal'
);
select throws_ok(
  $$ select pg_temp.change('task', 'a1000000-0000-4000-8000-000000000001', '{"project_id": null}', '2026-12-22T09:00:00Z', 'ai') $$,
  '22023', 'the AI may not set project_id', 'the AI cannot link a task'
);

-- The last completion follows the tasks.
select pg_temp.new_task('a1000000-0000-4000-8000-000000000002', '{"project_id": "b1000000-0000-4000-8000-000000000001"}');
select pg_temp.change('task', 'a1000000-0000-4000-8000-000000000002', '{"completed_at": "2026-12-22T09:00:00Z"}', '2026-12-22T09:00:00Z');
select is(pg_temp.last_done('b1000000-0000-4000-8000-000000000001'), '2026-12-22 09:00', 'completing a task moves it');
select pg_temp.change('task', 'a1000000-0000-4000-8000-000000000002', '{"completed_at": null}', '2026-12-22T10:00:00Z');
select is(pg_temp.last_done('b1000000-0000-4000-8000-000000000001'), '2026-12-21 09:00', 'reopening it moves it back');
select pg_temp.change('task', 'a1000000-0000-4000-8000-000000000002', '{"completed_at": "2026-12-22T11:00:00Z"}', '2026-12-22T11:00:00Z');
select pg_temp.change('task', 'a1000000-0000-4000-8000-000000000002', '{"deleted_at": "2026-12-22T12:00:00Z"}', '2026-12-22T12:00:00Z');
select is(pg_temp.last_done('b1000000-0000-4000-8000-000000000001'), '2026-12-21 09:00', 'a deleted task does not count');

select pg_temp.change('task', 'a1000000-0000-4000-8000-000000000001', '{"project_id": "b1000000-0000-4000-8000-000000000002"}', '2026-12-22T09:00:00Z');
select is(pg_temp.last_done('b1000000-0000-4000-8000-000000000001'), null, 'moving its only completed task away empties the old project');
select is(pg_temp.last_done('b1000000-0000-4000-8000-000000000002'), '2026-12-21 09:00', 'and fills the new one');

-- Subtasks follow their parent.
select pg_temp.new_task('a1000000-0000-4000-8000-000000000010', '{"project_id": "b1000000-0000-4000-8000-000000000001"}');
select pg_temp.new_task('a1000000-0000-4000-8000-000000000011',
  '{"parent_id": "a1000000-0000-4000-8000-000000000010", "project_id": "b1000000-0000-4000-8000-000000000002", "completed_at": "2026-12-25T09:00:00Z"}');
select is(pg_temp.last_done('b1000000-0000-4000-8000-000000000001'), '2026-12-25 09:00', 'a completed subtask counts in its parent''s project');
select is(pg_temp.last_done('b1000000-0000-4000-8000-000000000002'), '2026-12-21 09:00', 'not in the one it names itself');
select pg_temp.change('task', 'a1000000-0000-4000-8000-000000000010', '{"project_id": null}', '2026-12-25T10:00:00Z');
select is(pg_temp.last_done('b1000000-0000-4000-8000-000000000001'), null, 'moving the open parent takes the subtask along');
select pg_temp.change('task', 'a1000000-0000-4000-8000-000000000010', '{"deleted_at": "2026-12-25T11:00:00Z"}', '2026-12-25T11:00:00Z');
select is(pg_temp.last_done('b1000000-0000-4000-8000-000000000002'), '2026-12-25 09:00', 'with the parent deleted, its own project counts');

-- Direct writes outside apply_changes.
select throws_ok(
  $$ update public.projects set last_completed_at = now() $$, '42501', null, 'a client cannot write the last completion'
);
select throws_ok($$ delete from public.projects $$, '42501', null, 'projects cannot be deleted directly');
select throws_ok($$ delete from public.goals $$, '42501', null, 'goals cannot be deleted directly');
select throws_ok(
  $$ select sync.refresh_projects('11111111-1111-4111-8111-111111111111', '{}') $$, '42501', null, 'clients cannot run the refresh'
);

-- Another owner.
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);
select is((select count(*)::int from public.projects), 0, 'another owner sees no projects');
select is((select count(*)::int from public.goals), 0, 'nor goals');
select lives_ok(
  $$ select pg_temp.new_task('a2000000-0000-4000-8000-000000000001',
       '{"project_id": "b1000000-0000-4000-8000-000000000002", "completed_at": "2027-01-01T09:00:00Z"}') $$,
  'their task may name a project that is not theirs'
);
reset role;
select is(pg_temp.last_done('b1000000-0000-4000-8000-000000000002'), '2026-12-25 09:00', 'which changes nothing in it');
select is(
  (select project_id from public.tasks where id = 'a1000000-0000-4000-8000-000000000001'),
  'b1000000-0000-4000-8000-000000000002'::uuid, 'the link is stored on the task'
);

set local role anon;
select throws_ok($$ select * from public.projects $$, '42501', null, 'signed out, projects are closed');
select throws_ok($$ select * from public.goals $$, '42501', null, 'signed out, goals are closed');

select * from finish();
rollback;
