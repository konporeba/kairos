-- S-21 phase 3: public.save_breakdown — the owner's edited AI breakdown saved as subtasks.
begin;
create extension if not exists pgtap with schema extensions;
select plan(15);

insert into auth.users (id, aud, role, email)
values
  ('18000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'tb-owner@example.com'),
  ('18000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'tb-other@example.com');

insert into public.lists (id, owner_id, name, field_edited_at)
values ('a8000000-0000-4000-8000-000000000001', '18000000-0000-4000-8000-000000000001', 'Dom', '{}');

insert into public.tasks (id, owner_id, title, raw_input, captured_at, parent_id, list_id, completed_at, deleted_at, field_edited_at, field_source)
values
  ('e8000000-0000-4000-8000-000000000001', '18000000-0000-4000-8000-000000000001', 'Serwis piecyka', 'Serwis piecyka', now() - interval '9 days', null, 'a8000000-0000-4000-8000-000000000001', null, null, '{}', '{}'),
  ('e8000000-0000-4000-8000-000000000002', '18000000-0000-4000-8000-000000000001', 'Stuck subtask', 'Stuck subtask', now() - interval '9 days', 'e8000000-0000-4000-8000-000000000001', null, null, null, '{}', '{}'),
  ('e8000000-0000-4000-8000-000000000003', '18000000-0000-4000-8000-000000000001', 'Done', 'Done', now() - interval '9 days', null, null, now(), null, '{}', '{}'),
  ('e8000000-0000-4000-8000-000000000004', '18000000-0000-4000-8000-000000000001', 'Deleted', 'Deleted', now() - interval '9 days', null, null, null, now(), '{}', '{}'),
  ('e8000000-0000-4000-8000-000000000005', '18000000-0000-4000-8000-000000000001', 'Orphan subtask', 'Orphan subtask', now() - interval '9 days', 'e8000000-0000-4000-8000-000000000004', 'a8000000-0000-4000-8000-000000000001', null, null, '{}', '{}'),
  ('e8000000-0000-4000-8000-000000000021', '18000000-0000-4000-8000-000000000002', 'Other owner', 'Other owner', now() - interval '9 days', null, null, null, null, '{}', '{}');

select ok(
  not has_function_privilege('anon', 'public.save_breakdown(uuid, jsonb, text)', 'execute'),
  'anonymous callers cannot save a breakdown'
);

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"18000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

create temp table saved_ (ids uuid[]) on commit drop;
insert into saved_ select public.save_breakdown(
  'e8000000-0000-4000-8000-000000000001',
  jsonb_build_array(
    jsonb_build_object('title', '  Znaleźć   serwis ', 'due_date', '2027-01-12'),
    jsonb_build_object('title', 'Zadzwonić i umówić termin'),
    jsonb_build_object('title', 'Przygotować dokumenty', 'due_date', 'not a date')
  ),
  'claude-haiku-5-5'
);

select results_eq(
  $$ select title, due_date::text, list_id::text, field_source ->> 'title'
     from public.tasks where parent_id = 'e8000000-0000-4000-8000-000000000001' and id <> 'e8000000-0000-4000-8000-000000000002'
     order by captured_at $$,
  $$ values ('Znaleźć serwis', '2027-01-12', 'a8000000-0000-4000-8000-000000000001', 'ai'),
            ('Zadzwonić i umówić termin', null, 'a8000000-0000-4000-8000-000000000001', 'ai'),
            ('Przygotować dokumenty', null, 'a8000000-0000-4000-8000-000000000001', 'ai') $$,
  'steps become subtasks in order, in the parent''s list, stamped as the AI''s; only a real first date is kept'
);
select results_eq(
  $$ select count(*)::int, count(distinct batch_id)::int, bool_and(kind = 'applied' and field = 'created' and model = 'claude-haiku-5-5')
     from public.ai_changes where row_id in (select unnest(ids) from saved_) $$,
  $$ values (3, 1, true) $$,
  'one applied "created" change per step, all in one batch; the new ids are returned'
);
select is(
  (select after ->> 'title' from public.ai_changes a join public.tasks t on t.id = a.row_id
   where a.row_id = (select ids[1] from saved_)),
  'Znaleźć serwis',
  'the log carries the saved title'
);

select ok(
  (select bool_and(ai_sorted_at is not null) from public.tasks where id in (select unnest(ids) from saved_)),
  'steps are saved as sorted, so the AI sort leaves them in the parent''s list'
);

-- A subtask's steps go beside it.
select public.save_breakdown('e8000000-0000-4000-8000-000000000002', jsonb_build_array(jsonb_build_object('title', 'Sibling step')), 'claude-haiku-5-5');
select is(
  (select parent_id::text from public.tasks where title = 'Sibling step'),
  'e8000000-0000-4000-8000-000000000001',
  'a stuck subtask''s steps become its siblings'
);

-- A subtask whose parent was deleted (top-level on the device): its steps go to top level.
select public.save_breakdown('e8000000-0000-4000-8000-000000000005', jsonb_build_array(jsonb_build_object('title', 'Orphan step')), 'claude-haiku-5-5');
select results_eq(
  $$ select parent_id::text, list_id::text from public.tasks where title = 'Orphan step' $$,
  $$ values (null::text, 'a8000000-0000-4000-8000-000000000001') $$,
  'steps of a subtask whose parent is gone are saved top-level in its list, never two levels deep'
);

-- The owner wrote the steps (the AI was unavailable): owner tasks, no log.
select public.save_breakdown('e8000000-0000-4000-8000-000000000001', jsonb_build_array(jsonb_build_object('title', 'Owner step')), null);
select is(
  (select field_source ->> 'title' from public.tasks where title = 'Owner step'),
  'owner',
  'steps saved without a model are the owner''s'
);
select is_empty(
  $$ select 1 from public.ai_changes a join public.tasks t on t.id = a.row_id where t.title = 'Owner step' $$,
  'and nothing is logged as an AI change'
);

select throws_ok(
  $$ select public.save_breakdown('e8000000-0000-4000-8000-000000000021', '[{"title":"x"}]', 'm') $$,
  'P0002', null, 'another owner''s task cannot be broken down'
);
select throws_ok(
  $$ select public.save_breakdown('e8000000-0000-4000-8000-000000000003', '[{"title":"x"}]', 'm') $$,
  'P0002', null, 'a completed task cannot be broken down'
);
select throws_ok(
  $$ select public.save_breakdown('e8000000-0000-4000-8000-000000000004', '[{"title":"x"}]', 'm') $$,
  'P0002', null, 'a deleted task cannot be broken down'
);
select throws_ok(
  $$ select public.save_breakdown('e8000000-0000-4000-8000-000000000001',
       (select jsonb_agg(jsonb_build_object('title', 'step ' || i)) from generate_series(1, 11) i), 'm') $$,
  '22023', null, 'at most 10 steps'
);
select throws_ok(
  $$ select public.save_breakdown('e8000000-0000-4000-8000-000000000001', '[{"title":"   "}]', 'm') $$,
  '22023', null, 'a blank title is refused'
);

reset role;
select is(
  (select count(*)::int from public.tasks where owner_id = '18000000-0000-4000-8000-000000000002'),
  1,
  'the other owner''s tasks are untouched'
);

select * from finish();
rollback;
