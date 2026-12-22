-- tasks written through apply_changes: owner isolation, idempotent replay, field-level later-edit-wins,
-- rejected fields, no hard delete, and no access for anon.
begin;
create extension if not exists pgtap with schema extensions;
select plan(26);

insert into auth.users (id, aud, role, email)
values
  ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'test-owner@example.com'),
  ('22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'test-other@example.com');

select policies_are(
  'public', 'tasks',
  -- 'no tool tokens' is restrictive (S-18): it narrows the others and permits nothing itself.
  array['owner can read own tasks', 'owner can insert own tasks', 'owner can update own tasks', 'no tool tokens'],
  'tasks has select/insert/update policies, the tool-token guard, and no delete policy'
);

-- (a) owner
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

select lives_ok(
  $$ select public.apply_changes('[{
       "id": "c0000000-0000-4000-8000-000000000001",
       "entity": "task", "source": "owner",
       "row_id": "a0000000-0000-4000-8000-000000000001",
       "edited_at": "2026-12-14T10:00:00Z",
       "fields": {"title": "dentist", "raw_input": "dentist tomorrow !!!",
                  "due_date": "2026-12-15", "important": true, "urgent": true,
                  "captured_at": "2026-12-14T10:00:00Z"}
     }]'::jsonb) $$,
  'a new change runs'
);

select results_eq(
  $$ select id::text, owner_id::text, title, important, urgent
     from public.tasks where id = 'a0000000-0000-4000-8000-000000000001' $$,
  $$ values ('a0000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'dentist', true, true) $$,
  'a new change inserts the task under the caller'
);

select is(
  (select field_edited_at from public.tasks where id = 'a0000000-0000-4000-8000-000000000001'),
  jsonb_build_object(
    'title', '2026-12-14T10:00:00+00:00', 'raw_input', '2026-12-14T10:00:00+00:00',
    'due_date', '2026-12-14T10:00:00+00:00', 'captured_at', '2026-12-14T10:00:00+00:00',
    'important', '2026-12-14T10:00:00+00:00', 'urgent', '2026-12-14T10:00:00+00:00'),
  'every given field is stamped with the change''s edit time'
);

-- Replay the same change: still one row, same values.
select lives_ok(
  $$ select public.apply_changes('[{
       "id": "c0000000-0000-4000-8000-000000000001",
       "entity": "task", "source": "owner",
       "row_id": "a0000000-0000-4000-8000-000000000001",
       "edited_at": "2026-12-14T10:00:00Z",
       "fields": {"title": "dentist", "raw_input": "dentist tomorrow !!!",
                  "due_date": "2026-12-15", "important": true, "urgent": true,
                  "captured_at": "2026-12-14T10:00:00Z"}
     }]'::jsonb) $$,
  'replaying a change succeeds'
);

select results_eq(
  $$ select count(*)::int, max(title), max(due_date)::text, bool_and(important)
     from public.tasks where id = 'a0000000-0000-4000-8000-000000000001' $$,
  $$ values (1, 'dentist', '2026-12-15', true) $$,
  'replay leaves one row with the same values'
);

-- A newer title edit, then in one batch an older title edit and a newer due_date edit.
select lives_ok(
  $$ select public.apply_changes('[{
       "id": "c0000000-0000-4000-8000-000000000002",
       "entity": "task", "source": "owner",
       "row_id": "a0000000-0000-4000-8000-000000000001",
       "edited_at": "2026-12-14T12:00:00Z",
       "fields": {"title": "dentist appointment"}
     }]'::jsonb) $$,
  'a newer title edit applies'
);

select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c0000000-0000-4000-8000-000000000003",
        "entity": "task", "source": "owner",
       "row_id": "a0000000-0000-4000-8000-000000000001",
        "edited_at": "2026-12-14T11:00:00Z",
        "fields": {"title": "old title"}},
       {"id": "c0000000-0000-4000-8000-000000000004",
        "entity": "task", "source": "owner",
       "row_id": "a0000000-0000-4000-8000-000000000001",
        "edited_at": "2026-12-14T13:00:00Z",
        "fields": {"due_date": "2026-12-16"}}
     ]'::jsonb) $$,
  'a batch with an older title edit and a newer due_date edit runs'
);

select results_eq(
  $$ select title, due_date::text from public.tasks where id = 'a0000000-0000-4000-8000-000000000001' $$,
  $$ values ('dentist appointment', '2026-12-16') $$,
  'an older title edit is ignored while a newer due_date edit in the same batch applies'
);

select is(
  (select field_edited_at ->> 'title' from public.tasks where id = 'a0000000-0000-4000-8000-000000000001'),
  '2026-12-14T12:00:00+00:00',
  'an ignored edit leaves the field''s edit time unchanged'
);

select throws_ok(
  $$ select public.apply_changes('[{
       "id": "c0000000-0000-4000-8000-000000000005",
       "entity": "task", "source": "owner",
       "row_id": "a0000000-0000-4000-8000-000000000001",
       "edited_at": "2026-12-14T14:00:00Z",
       "fields": {"owner_id": "22222222-2222-4222-8222-222222222222"}
     }]'::jsonb) $$,
  '22023',
  'unknown task field: owner_id',
  'an unknown field is rejected'
);

select throws_ok(
  $$ select public.apply_changes('[{
       "id": "c0000000-0000-4000-8000-000000000006",
       "entity": "task", "source": "owner",
       "row_id": "a0000000-0000-4000-8000-000000000002",
       "edited_at": "2026-12-14T14:00:00Z",
       "fields": {"title": "   ", "raw_input": "   ", "captured_at": "2026-12-14T14:00:00Z"}
     }]'::jsonb) $$,
  '23514',
  null,
  'an empty title is rejected on insert'
);

select throws_ok(
  $$ select public.apply_changes('[{
       "id": "c0000000-0000-4000-8000-000000000007",
       "entity": "task", "source": "owner",
       "row_id": "a0000000-0000-4000-8000-000000000001",
       "edited_at": "2026-12-14T14:00:00Z",
       "fields": {"title": ""}
     }]'::jsonb) $$,
  '23514',
  null,
  'an empty title is rejected on update'
);

select throws_ok(
  $$ select public.apply_changes('[{
       "id": "c0000000-0000-4000-8000-000000000008",
       "entity": "task", "source": "owner",
       "row_id": "a0000000-0000-4000-8000-000000000003",
       "edited_at": "2026-12-14T14:00:00Z",
       "fields": {"title": "no raw input"}
     }]'::jsonb) $$,
  '22023',
  null,
  'a new task without raw_input and captured_at is rejected'
);

-- Device A clears the date; device B (offline, later) sets only a time: the time follows
-- the empty date instead of failing the batch (which used to block sync for good).
select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c0000000-0000-4000-8000-000000000010",
        "entity": "task", "source": "owner",
       "row_id": "a0000000-0000-4000-8000-000000000004",
        "edited_at": "2026-12-14T09:00:00Z",
        "fields": {"title": "call", "raw_input": "call tomorrow 3pm", "due_date": "2026-12-15",
                   "due_time": "15:00", "captured_at": "2026-12-14T09:00:00Z"}},
       {"id": "c0000000-0000-4000-8000-000000000011",
        "entity": "task", "source": "owner",
       "row_id": "a0000000-0000-4000-8000-000000000004",
        "edited_at": "2026-12-14T10:00:00Z",
        "fields": {"due_date": null, "due_time": null}},
       {"id": "c0000000-0000-4000-8000-000000000012",
        "entity": "task", "source": "owner",
       "row_id": "a0000000-0000-4000-8000-000000000004",
        "edited_at": "2026-12-14T11:00:00Z",
        "fields": {"due_time": "16:00"}}
     ]'::jsonb) $$,
  'a time set after the date was cleared does not fail the batch'
);

select results_eq(
  $$ select due_date, due_time from public.tasks where id = 'a0000000-0000-4000-8000-000000000004' $$,
  $$ values (null::date, null::time) $$,
  'with no date, the merged time is cleared'
);

select lives_ok(
  $$ delete from public.tasks where id = 'a0000000-0000-4000-8000-000000000001' $$,
  'owner delete statement runs'
);
select isnt_empty(
  $$ select 1 from public.tasks where id = 'a0000000-0000-4000-8000-000000000001' $$,
  'owner cannot hard-delete a task (no delete policy)'
);

-- Direct writes can't hand a row to another owner: the policies' checks refuse both.
select throws_ok(
  $$ insert into public.tasks (id, owner_id, title, raw_input, captured_at)
     values ('a0000000-0000-4000-8000-000000000009', '22222222-2222-4222-8222-222222222222',
             'planted', 'planted', now()) $$,
  '42501',
  null,
  'owner cannot insert a task for another owner'
);
select throws_ok(
  $$ update public.tasks set owner_id = '22222222-2222-4222-8222-222222222222'
     where id = 'a0000000-0000-4000-8000-000000000001' $$,
  '42501',
  null,
  'owner cannot give a task to another owner'
);

-- (b) another authenticated user
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);

select is_empty(
  $$ select 1 from public.tasks $$,
  'another user sees none of the owner''s tasks'
);

select throws_ok(
  $$ select public.apply_changes('[{
       "id": "c0000000-0000-4000-8000-000000000009",
       "entity": "task", "source": "owner",
       "row_id": "a0000000-0000-4000-8000-000000000001",
       "edited_at": "2026-12-15T10:00:00Z",
       "fields": {"title": "hijacked", "raw_input": "hijacked", "captured_at": "2026-12-15T10:00:00Z"}
     }]'::jsonb) $$,
  '23505',
  null,
  'another user cannot write the owner''s task through apply_changes'
);

select lives_ok(
  $$ update public.tasks set title = 'hijacked' $$,
  'another user''s direct update statement runs'
);

-- (c) anon
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);

select throws_ok(
  $$ select public.apply_changes('[]'::jsonb) $$,
  '42501',
  null,
  'anon cannot execute apply_changes'
);

select is_empty(
  $$ select 1 from public.tasks $$,
  'anon sees no tasks'
);

-- (d) back as the database owner: nothing the other user tried changed the owner's task.
reset role;

select results_eq(
  $$ select owner_id::text, title, due_date::text from public.tasks
     where id = 'a0000000-0000-4000-8000-000000000001' $$,
  $$ values ('11111111-1111-4111-8111-111111111111', 'dentist appointment', '2026-12-16') $$,
  'the owner''s task is unchanged by another user'
);

select * from finish();
rollback;
