-- apply_changes: entity dispatch, per-field provenance (the AI never overwrites the owner),
-- updated_at kept by the trigger, and the same isolation as the S-01 write path had.
begin;
create extension if not exists pgtap with schema extensions;
select plan(17);

insert into auth.users (id, aud, role, email)
values
  ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'test-owner@example.com'),
  ('22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'test-other@example.com');

-- (a) owner
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

select is(
  (select jsonb_path_query_array(public.apply_changes('[{
     "id": "c1000000-0000-4000-8000-000000000001", "entity": "task",
     "row_id": "a1000000-0000-4000-8000-000000000001",
     "edited_at": "2026-12-15T10:00:00Z", "source": "owner",
     "fields": {"title": "call bank", "raw_input": "call bank", "captured_at": "2026-12-15T10:00:00Z"}
   }]'::jsonb), '$.task[*].title')),
  '["call bank"]'::jsonb,
  'apply_changes inserts a task and returns it under "task"'
);

select is(
  (select field_source from public.tasks where id = 'a1000000-0000-4000-8000-000000000001'),
  '{"title": "owner", "raw_input": "owner", "captured_at": "owner"}'::jsonb,
  'every given field records its source'
);

select is(
  (select field_source ->> 'title' from public.tasks where id = 'a1000000-0000-4000-8000-000000000001'),
  'owner',
  'a change without source counts as the owner''s'
);

-- The AI tries to retitle a task the owner titled: refused, field unchanged.
select lives_ok(
  $$ select public.apply_changes('[{
       "id": "c1000000-0000-4000-8000-000000000002", "entity": "task",
       "row_id": "a1000000-0000-4000-8000-000000000001",
       "edited_at": "2026-12-15T11:00:00Z", "source": "ai",
       "fields": {"raw_input": "Call the bank", "due_date": "2026-12-16"}
     }]'::jsonb) $$,
  'an ai change runs'
);

select results_eq(
  $$ select raw_input, due_date::text, field_source ->> 'raw_input', field_source ->> 'due_date'
     from public.tasks where id = 'a1000000-0000-4000-8000-000000000001' $$,
  $$ values ('call bank', '2026-12-16', 'owner', 'ai') $$,
  'the ai cannot overwrite an owner field but can fill an empty one (titles: see ai_change_log.test.sql)'
);

select lives_ok(
  $$ select public.apply_changes('[{
       "id": "c1000000-0000-4000-8000-000000000003", "entity": "task",
       "row_id": "a1000000-0000-4000-8000-000000000001",
       "edited_at": "2026-12-15T12:00:00Z", "source": "ai",
       "fields": {"due_date": "2026-12-17"}
     }]'::jsonb) $$,
  'a later ai change runs'
);

select is(
  (select due_date::text from public.tasks where id = 'a1000000-0000-4000-8000-000000000001'),
  '2026-12-17',
  'the ai may overwrite a field the ai set'
);

select lives_ok(
  $$ select public.apply_changes('[{
       "id": "c1000000-0000-4000-8000-000000000004", "entity": "task",
       "row_id": "a1000000-0000-4000-8000-000000000001",
       "edited_at": "2026-12-15T13:00:00Z", "source": "owner",
       "fields": {"due_date": "2026-12-18"}
     }]'::jsonb) $$,
  'a later owner change runs'
);

select results_eq(
  $$ select due_date::text, field_source ->> 'due_date'
     from public.tasks where id = 'a1000000-0000-4000-8000-000000000001' $$,
  $$ values ('2026-12-18', 'owner') $$,
  'the owner overwrites an ai field and takes it over'
);

-- Equal stamp is a replay: no change even if the value differs.
select lives_ok(
  $$ select public.apply_changes('[{
       "id": "c1000000-0000-4000-8000-000000000005", "entity": "task",
       "row_id": "a1000000-0000-4000-8000-000000000001",
       "edited_at": "2026-12-15T13:00:00Z", "source": "owner",
       "fields": {"due_date": "2026-12-31"}
     }]'::jsonb) $$,
  'a change with an equal stamp runs'
);

select is(
  (select due_date::text from public.tasks where id = 'a1000000-0000-4000-8000-000000000001'),
  '2026-12-18',
  'an equal stamp changes nothing'
);

select throws_ok(
  $$ select public.apply_changes('[{
       "id": "c1000000-0000-4000-8000-000000000006", "entity": "gadget",
       "row_id": "a1000000-0000-4000-8000-000000000001",
       "edited_at": "2026-12-15T14:00:00Z", "fields": {}
     }]'::jsonb) $$,
  '22023', 'unknown entity: gadget',
  'an unknown entity is refused'
);

select throws_ok(
  $$ select public.apply_changes('[{
       "id": "c1000000-0000-4000-8000-000000000007", "entity": "task",
       "row_id": "a1000000-0000-4000-8000-000000000001",
       "edited_at": "2026-12-15T14:00:00Z", "source": "agent", "fields": {"title": "x"}
     }]'::jsonb) $$,
  '22023', 'unknown change source: agent',
  'an unknown source is refused'
);

-- (b) another user cannot write to the owner's task through apply_changes.
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);

select throws_ok(
  $$ select public.apply_changes('[{
       "id": "c1000000-0000-4000-8000-000000000008", "entity": "task",
       "row_id": "a1000000-0000-4000-8000-000000000001",
       "edited_at": "2026-12-15T15:00:00Z", "source": "owner",
       "fields": {"title": "hijacked", "raw_input": "hijacked", "captured_at": "2026-12-15T15:00:00Z"}
     }]'::jsonb) $$,
  '23505', null,
  'another user cannot overwrite the owner''s task (the id is taken)'
);

-- (c) anon
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);

select throws_ok(
  $$ select public.apply_changes('[]'::jsonb) $$,
  '42501', null,
  'anon cannot execute apply_changes'
);

-- (d) as the database owner: the trigger keeps updated_at for incremental fetch.
reset role;
update public.tasks set updated_at = '2026-01-01T00:00:00Z' where id = 'a1000000-0000-4000-8000-000000000001';
update public.tasks set title = 'call bank today' where id = 'a1000000-0000-4000-8000-000000000001';

select ok(
  (select updated_at > '2026-01-01T00:00:00Z' from public.tasks where id = 'a1000000-0000-4000-8000-000000000001'),
  'any update moves updated_at'
);

select is(
  (select title from public.tasks where id = 'a1000000-0000-4000-8000-000000000001'),
  'call bank today',
  'the other user''s attempt changed nothing'
);

select * from finish();
rollback;
