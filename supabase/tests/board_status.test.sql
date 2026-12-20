-- S-08 phase 2: the board status (migration 20261223090000) defaults to todo, syncs like other
-- owner fields (later edit wins), refuses bad values and any AI change, and stays the owner's.
begin;
create extension if not exists pgtap with schema extensions;
select plan(10);

insert into auth.users (id, aud, role, email) values
  ('18000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'bs-owner@example.com'),
  ('18000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'bs-other@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"18000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

select public.apply_changes('[
  {"id": "c8000000-0000-4000-8000-000000000001", "entity": "task", "row_id": "e8000000-0000-4000-8000-000000000001",
   "edited_at": "2026-12-20T09:00:00Z", "source": "owner",
   "fields": {"title": "write report", "raw_input": "write report", "captured_at": "2026-12-20T09:00:00Z"}},
  {"id": "c8000000-0000-4000-8000-000000000002", "entity": "task", "row_id": "e8000000-0000-4000-8000-000000000002",
   "edited_at": "2026-12-20T09:00:00Z", "source": "owner",
   "fields": {"title": "plan trip", "raw_input": "plan trip", "captured_at": "2026-12-20T09:00:00Z", "board_status": "doing"}}
]'::jsonb);
select results_eq(
  $$ select board_status from public.tasks order by id $$,
  $$ values ('todo'), ('doing') $$,
  'a new task is todo unless its capture says otherwise');

select public.apply_changes('[
  {"id": "c8000000-0000-4000-8000-000000000003", "entity": "task", "row_id": "e8000000-0000-4000-8000-000000000001",
   "edited_at": "2026-12-20T10:00:00Z", "source": "owner", "fields": {"board_status": "doing"}}
]'::jsonb);
select results_eq(
  $$ select board_status, field_source ->> 'board_status' from public.tasks where id = 'e8000000-0000-4000-8000-000000000001' $$,
  $$ values ('doing', 'owner') $$,
  'an owner change sets it, stamped owner');

select public.apply_changes('[
  {"id": "c8000000-0000-4000-8000-000000000004", "entity": "task", "row_id": "e8000000-0000-4000-8000-000000000001",
   "edited_at": "2026-12-20T09:30:00Z", "source": "owner", "fields": {"board_status": "todo"}}
]'::jsonb);
select is((select board_status from public.tasks where id = 'e8000000-0000-4000-8000-000000000001'), 'doing', 'an older change loses');

-- Reopening writes completed_at null and todo together (the device does this).
select public.apply_changes('[
  {"id": "c8000000-0000-4000-8000-000000000005", "entity": "task", "row_id": "e8000000-0000-4000-8000-000000000001",
   "edited_at": "2026-12-20T11:00:00Z", "source": "owner", "fields": {"completed_at": "2026-12-20T11:00:00Z"}},
  {"id": "c8000000-0000-4000-8000-000000000006", "entity": "task", "row_id": "e8000000-0000-4000-8000-000000000001",
   "edited_at": "2026-12-20T11:05:00Z", "source": "owner", "fields": {"completed_at": null, "board_status": "todo"}}
]'::jsonb);
select results_eq(
  $$ select completed_at, board_status from public.tasks where id = 'e8000000-0000-4000-8000-000000000001' $$,
  $$ values (null::timestamptz, 'todo') $$,
  'reopening puts the task back in todo');

select throws_ok(
  $$ select public.apply_changes('[{"id": "c8000000-0000-4000-8000-000000000010", "entity": "task", "row_id": "e8000000-0000-4000-8000-000000000001",
       "edited_at": "2026-12-20T12:00:00Z", "source": "owner", "fields": {"board_status": "done"}}]'::jsonb) $$,
  '22023', null, 'a value other than todo or doing is refused');
select throws_ok(
  $$ select public.apply_changes('[{"id": "c8000000-0000-4000-8000-000000000011", "entity": "task", "row_id": "e8000000-0000-4000-8000-000000000001",
       "edited_at": "2026-12-20T12:00:00Z", "source": "owner", "fields": {"board_status": null}}]'::jsonb) $$,
  '22023', null, 'an empty value is refused');
select throws_ok(
  $$ select public.apply_changes('[{"id": "c8000000-0000-4000-8000-000000000012", "entity": "task", "row_id": "e8000000-0000-4000-8000-000000000001",
       "edited_at": "2026-12-20T12:00:00Z", "source": "ai", "fields": {"board_status": "doing"}}]'::jsonb) $$,
  '22023', null, 'the AI may not set it');

-- Another owner can neither see nor change it.
select set_config('request.jwt.claims', '{"sub":"18000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select throws_ok(
  $$ select public.apply_changes('[{"id": "c8000000-0000-4000-8000-000000000020", "entity": "task", "row_id": "e8000000-0000-4000-8000-000000000002",
       "edited_at": "2026-12-20T13:00:00Z", "source": "owner",
       "fields": {"title": "x", "raw_input": "x", "captured_at": "2026-12-20T13:00:00Z", "board_status": "todo"}}]'::jsonb) $$,
  '23505', null, 'another owner cannot write it through apply_changes');
select lives_ok($$ update public.tasks set board_status = 'todo' $$, 'another owner''s direct update runs');
reset role;
select is((select board_status from public.tasks where id = 'e8000000-0000-4000-8000-000000000002'), 'doing', 'and changes nothing');

select * from finish();
rollback;
