-- S-19: the time log. Owner-only (RLS and column grants), written through
-- apply_changes by the owner, never the AI; one open timer at a time; values normalised.
begin;
create extension if not exists pgtap with schema extensions;
select plan(23);

insert into auth.users (id, aud, role, email)
values
  ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'test-owner@example.com'),
  ('22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'test-other@example.com');

insert into public.tasks (id, owner_id, title, raw_input, captured_at)
values
  ('a1000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'Write report', 'Write report', now()),
  ('a1000000-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'Call plumber', 'Call plumber', now()),
  ('a2000000-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'Other task', 'Other task', now());

select ok((select relrowsecurity from pg_class where oid = 'public.time_entries'::regclass), 'time_entries has RLS');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

-- A timer run starts.
select is(
  (select jsonb_array_length(r -> 'time_entry') from public.apply_changes('[
     {"id": "c1000000-0000-4000-8000-000000000001", "entity": "time_entry", "row_id": "e1000000-0000-4000-8000-000000000001",
      "edited_at": "2026-12-21T09:00:00Z", "source": "owner",
      "fields": {"task_id": "a1000000-0000-4000-8000-000000000001", "kind": "timer", "started_at": "2026-12-21T09:00:00Z"}}
   ]'::jsonb) as r),
  1,
  'starting a timer returns the run'
);
select is(
  (select ended_at from public.time_entries where id = 'e1000000-0000-4000-8000-000000000001'),
  null,
  'a running timer has no end'
);

-- One timer at a time: a second open run closes the first at its start.
select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c1000000-0000-4000-8000-000000000002", "entity": "time_entry", "row_id": "e1000000-0000-4000-8000-000000000002",
        "edited_at": "2026-12-21T09:30:00Z", "source": "owner",
        "fields": {"task_id": "a1000000-0000-4000-8000-000000000002", "kind": "timer", "started_at": "2026-12-21T09:30:00Z"}}
     ]'::jsonb) $$,
  'a second timer starts'
);
select is(
  (select ended_at from public.time_entries where id = 'e1000000-0000-4000-8000-000000000001'),
  '2026-12-21T09:30:00Z'::timestamptz,
  'starting a second timer stops the first at the new start'
);

-- A real stop made earlier on an offline device still wins over that automatic close (F3).
select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c1000000-0000-4000-8000-000000000020", "entity": "time_entry", "row_id": "e1000000-0000-4000-8000-000000000001",
        "edited_at": "2026-12-21T09:20:00Z", "source": "owner", "fields": {"ended_at": "2026-12-21T09:20:00Z"}}
     ]'::jsonb) $$,
  'a late real stop syncs'
);
select is(
  (select ended_at from public.time_entries where id = 'e1000000-0000-4000-8000-000000000001'),
  '2026-12-21T09:20:00Z'::timestamptz,
  'the real stop wins over the automatic close'
);

-- An offline device starts an older run later: it is closed at the newer run's start.
select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c1000000-0000-4000-8000-000000000003", "entity": "time_entry", "row_id": "e1000000-0000-4000-8000-000000000003",
        "edited_at": "2026-12-21T09:20:00Z", "source": "owner",
        "fields": {"task_id": "a1000000-0000-4000-8000-000000000001", "kind": "timer", "started_at": "2026-12-21T09:20:00Z"}}
     ]'::jsonb) $$,
  'an older open run arrives late'
);
select results_eq(
  $$ select id::text, ended_at from public.time_entries where kind = 'timer' and ended_at is null $$,
  $$ values ('e1000000-0000-4000-8000-000000000002', null::timestamptz) $$,
  'still one open timer: the late older run is closed at the newer start'
);

-- A run left open for 14 hours is capped at 4 hours when a new one starts.
select public.apply_changes('[
  {"id": "c1000000-0000-4000-8000-000000000004", "entity": "time_entry", "row_id": "e1000000-0000-4000-8000-000000000004",
   "edited_at": "2026-12-21T23:30:00Z", "source": "owner",
   "fields": {"task_id": "a1000000-0000-4000-8000-000000000001", "kind": "timer", "started_at": "2026-12-21T23:30:00Z"}}
]'::jsonb);
select is(
  (select ended_at from public.time_entries where id = 'e1000000-0000-4000-8000-000000000002'),
  '2026-12-21T13:30:00Z'::timestamptz,
  'a forgotten run is closed at most 4 hours after it started'
);

-- Stopping: an end before the start becomes the start; the real minutes can be set.
select public.apply_changes('[
  {"id": "c1000000-0000-4000-8000-000000000005", "entity": "time_entry", "row_id": "e1000000-0000-4000-8000-000000000004",
   "edited_at": "2026-12-22T00:00:00Z", "source": "owner", "fields": {"ended_at": "2026-12-21T20:00:00Z", "minutes": 25}}
]'::jsonb);
select results_eq(
  $$ select ended_at, minutes from public.time_entries where id = 'e1000000-0000-4000-8000-000000000004' $$,
  $$ values ('2026-12-21T23:30:00Z'::timestamptz, 25) $$,
  'an end before the start is clamped to the start; the entered minutes are kept'
);

-- Answers.
select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c1000000-0000-4000-8000-000000000006", "entity": "time_entry", "row_id": "e1000000-0000-4000-8000-000000000006",
        "edited_at": "2026-12-21T10:00:00Z", "source": "owner",
        "fields": {"task_id": "a1000000-0000-4000-8000-000000000002", "kind": "answer", "started_at": "2026-12-21T10:00:00Z", "minutes": 60}}
     ]'::jsonb) $$,
  'an answer is logged'
);
select throws_ok(
  $$ select public.apply_changes('[
       {"id": "c1000000-0000-4000-8000-000000000007", "entity": "time_entry", "row_id": "e1000000-0000-4000-8000-000000000007",
        "edited_at": "2026-12-21T10:00:00Z", "source": "owner",
        "fields": {"task_id": "a1000000-0000-4000-8000-000000000002", "kind": "answer", "started_at": "2026-12-21T10:00:00Z", "minutes": 0}}
     ]'::jsonb) $$,
  '22023',
  'an answer needs minutes from 1 to 1440',
  'an answer without valid minutes is refused'
);
select throws_ok(
  $$ select public.apply_changes('[
       {"id": "c1000000-0000-4000-8000-000000000008", "entity": "time_entry", "row_id": "e1000000-0000-4000-8000-000000000008",
        "edited_at": "2026-12-21T10:00:00Z", "source": "owner",
        "fields": {"task_id": "a1000000-0000-4000-8000-000000000002", "kind": "timer"}}
     ]'::jsonb) $$,
  '22023',
  'a new time entry needs kind (timer or answer) and started_at',
  'a timer without a start is refused'
);
select throws_ok(
  $$ select public.apply_changes('[
       {"id": "c1000000-0000-4000-8000-000000000009", "entity": "time_entry", "row_id": "e1000000-0000-4000-8000-000000000006",
        "edited_at": "2026-12-21T11:00:00Z", "source": "owner", "fields": {"kind": "timer"}}
     ]'::jsonb) $$,
  '22023',
  'a time entry''s kind cannot change',
  'an entry''s kind cannot change'
);
select throws_ok(
  $$ select public.apply_changes('[
       {"id": "c1000000-0000-4000-8000-000000000010", "entity": "time_entry", "row_id": "e1000000-0000-4000-8000-000000000010",
        "edited_at": "2026-12-21T10:00:00Z", "source": "ai",
        "fields": {"task_id": "a1000000-0000-4000-8000-000000000002", "kind": "answer", "started_at": "2026-12-21T10:00:00Z", "minutes": 30}}
     ]'::jsonb) $$,
  '42501',
  'only the owner logs time',
  'the AI cannot log time'
);
select throws_ok(
  $$ select public.apply_changes('[
       {"id": "c1000000-0000-4000-8000-000000000011", "entity": "time_entry", "row_id": "e1000000-0000-4000-8000-000000000011",
        "edited_at": "2026-12-21T10:00:00Z", "source": "owner",
        "fields": {"task_id": "a2000000-0000-4000-8000-000000000001", "kind": "answer", "started_at": "2026-12-21T10:00:00Z", "minutes": 30}}
     ]'::jsonb) $$,
  '22023',
  'time can only be logged on your own task',
  'time cannot be logged on another owner''s task'
);

-- Direct writes outside apply_changes: the kind is not writable, rows cannot be deleted.
select throws_ok(
  $$ update public.time_entries set kind = 'answer' where id = 'e1000000-0000-4000-8000-000000000001' $$,
  '42501',
  null,
  'a direct update cannot change the kind'
);
select throws_ok(
  $$ delete from public.time_entries $$,
  '42501',
  null,
  'entries cannot be deleted directly'
);

-- Another owner sees none of them.
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);
select is((select count(*)::int from public.time_entries), 0, 'another owner sees no entries');

-- Logging time marks the task, so devices keep it as estimate history (review fix F1).
reset role;
select ok((select has_time from public.tasks where id = 'a1000000-0000-4000-8000-000000000001'), 'a task with logged time is marked');
select ok(not (select has_time from public.tasks where id = 'a2000000-0000-4000-8000-000000000001'), 'a task without logged time is not');

-- Deleting a task for good removes its entries.
delete from public.tasks where id = 'a1000000-0000-4000-8000-000000000002';
select is(
  (select count(*)::int from public.time_entries where task_id = 'a1000000-0000-4000-8000-000000000002'),
  0,
  'deleting a task removes its time entries'
);

select * from finish();
rollback;
