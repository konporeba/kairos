-- S-02 phase 3: folders and lists sync through apply_changes like tasks: owner only, no hard
-- delete, field merge with provenance, blank names keep the previous one, list_id on tasks.
begin;
create extension if not exists pgtap with schema extensions;
select plan(19);

insert into auth.users (id, aud, role, email)
values
  ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'test-owner@example.com'),
  ('22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'test-other@example.com');

select ok((select relrowsecurity from pg_class where oid = 'public.folders'::regclass), 'folders has RLS');
select ok((select relrowsecurity from pg_class where oid = 'public.lists'::regclass), 'lists has RLS');

-- (a) owner: a task can point at a list created later in the same batch.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

select is(
  (select jsonb_build_array(
     jsonb_array_length(r -> 'task'), jsonb_array_length(r -> 'folder'), jsonb_array_length(r -> 'list'))
   from public.apply_changes('[
     {"id": "c3000000-0000-4000-8000-000000000001", "entity": "task", "row_id": "d1000000-0000-4000-8000-000000000001",
      "edited_at": "2026-12-15T10:00:00Z", "source": "owner",
      "fields": {"title": "call plumber", "raw_input": "call plumber ~home", "captured_at": "2026-12-15T10:00:00Z",
                 "list_id": "e1000000-0000-4000-8000-000000000001"}},
     {"id": "c3000000-0000-4000-8000-000000000002", "entity": "folder", "row_id": "f1000000-0000-4000-8000-000000000001",
      "edited_at": "2026-12-15T10:00:00Z", "source": "owner", "fields": {"name": "  Personal "}},
     {"id": "c3000000-0000-4000-8000-000000000003", "entity": "list", "row_id": "e1000000-0000-4000-8000-000000000001",
      "edited_at": "2026-12-15T10:00:00Z", "source": "owner",
      "fields": {"name": "Home", "folder_id": "f1000000-0000-4000-8000-000000000001"}}
   ]'::jsonb) as r),
  '[1, 1, 1]'::jsonb,
  'apply_changes takes tasks, folders and lists in one batch and returns each'
);

select results_eq(
  $$ select t.list_id::text, l.name, l.folder_id::text, f.name
     from public.tasks t join public.lists l on l.id = t.list_id join public.folders f on f.id = l.folder_id
     where t.id = 'd1000000-0000-4000-8000-000000000001' $$,
  $$ values ('e1000000-0000-4000-8000-000000000001', 'Home', 'f1000000-0000-4000-8000-000000000001', 'Personal') $$,
  'the task is in the list, the list in the folder; names are trimmed'
);

select is(
  (select field_source from public.lists where id = 'e1000000-0000-4000-8000-000000000001'),
  '{"name": "owner", "folder_id": "owner"}'::jsonb,
  'list fields record their source'
);

-- A blank name keeps the previous one; other fields of the change still apply.
select lives_ok(
  $$ select public.apply_changes('[{"id": "c3000000-0000-4000-8000-000000000004", "entity": "list",
       "row_id": "e1000000-0000-4000-8000-000000000001", "edited_at": "2026-12-15T11:00:00Z", "source": "owner",
       "fields": {"name": "   ", "colour": "teal"}}]'::jsonb) $$,
  'a blank list name is not refused'
);

select results_eq(
  $$ select name, colour from public.lists where id = 'e1000000-0000-4000-8000-000000000001' $$,
  $$ values ('Home', 'teal') $$,
  'a blank name keeps the previous name'
);

select lives_ok(
  $$ select public.apply_changes('[{"id": "c3000000-0000-4000-8000-000000000005", "entity": "folder",
       "row_id": "f2000000-0000-4000-8000-000000000002", "edited_at": "2026-12-15T10:00:00Z", "source": "owner",
       "fields": {"name": ""}}]'::jsonb) $$,
  'a new folder with a blank name is not refused'
);

select is(
  (select name from public.folders where id = 'f2000000-0000-4000-8000-000000000002'),
  'Untitled',
  'a new folder with a blank name is called Untitled'
);

-- Later edit wins; equal stamp is a replay; the AI never renames what the owner named.
select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c3000000-0000-4000-8000-000000000006", "entity": "list", "row_id": "e1000000-0000-4000-8000-000000000001",
        "edited_at": "2026-12-15T09:00:00Z", "source": "owner", "fields": {"name": "older"}},
       {"id": "c3000000-0000-4000-8000-000000000007", "entity": "list", "row_id": "e1000000-0000-4000-8000-000000000001",
        "edited_at": "2026-12-15T12:00:00Z", "source": "ai", "fields": {"name": "AI name"}},
       {"id": "c3000000-0000-4000-8000-000000000008", "entity": "folder", "row_id": "f1000000-0000-4000-8000-000000000001",
        "edited_at": "2026-12-15T12:00:00Z", "source": "owner", "fields": {"deleted_at": "2026-12-15T12:00:00Z"}}
     ]'::jsonb) $$,
  'older, ai and delete changes run'
);

select results_eq(
  $$ select l.name, f.deleted_at is not null from public.lists l, public.folders f
     where l.id = 'e1000000-0000-4000-8000-000000000001' and f.id = 'f1000000-0000-4000-8000-000000000001' $$,
  $$ values ('Home', true) $$,
  'an older edit and an ai rename are ignored; a delete is a timestamp'
);

select throws_ok(
  $$ select public.apply_changes('[{"id": "c3000000-0000-4000-8000-000000000009", "entity": "list",
       "row_id": "e1000000-0000-4000-8000-000000000001", "edited_at": "2026-12-15T13:00:00Z", "fields": {"owner_id": "x"}}]'::jsonb) $$,
  '22023', null,
  'an unknown list field is refused'
);

select throws_ok(
  $$ select public.apply_changes('[{"id": "c3000000-0000-4000-8000-000000000010", "entity": "folder",
       "row_id": "f1000000-0000-4000-8000-000000000001", "edited_at": "2026-12-15T13:00:00Z", "fields": {"colour": "red"}}]'::jsonb) $$,
  '22023', null,
  'an unknown folder field is refused'
);

select lives_ok(
  $$ delete from public.lists where id = 'e1000000-0000-4000-8000-000000000001' $$,
  'a delete statement runs'
);

select is(
  (select count(*)::int from public.lists where id = 'e1000000-0000-4000-8000-000000000001'),
  1,
  'but removes nothing: there is no delete policy'
);

-- (b) another user sees nothing and cannot take over the ids.
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);

select is((select count(*)::int from public.lists) + (select count(*)::int from public.folders), 0,
  'another user sees no folders or lists');

select throws_ok(
  $$ select public.apply_changes('[{"id": "c3000000-0000-4000-8000-000000000011", "entity": "list",
       "row_id": "e1000000-0000-4000-8000-000000000001", "edited_at": "2026-12-15T14:00:00Z", "fields": {"name": "mine"}}]'::jsonb) $$,
  '23505', null,
  'another user cannot overwrite the owner''s list'
);

-- (c) anon
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);

select is((select count(*)::int from public.lists) + (select count(*)::int from public.folders), 0,
  'anon sees no folders or lists');
select throws_ok($$ select public.apply_changes('[]'::jsonb) $$, '42501', null, 'anon cannot write through apply_changes');

select * from finish();
rollback;
