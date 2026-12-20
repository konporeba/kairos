-- S-11 phase 4 (migration 20261228110000): a subtask copy the server adds for a repeating task
-- keeps waiting on the same person, with a fresh default follow-up and no history.
begin;
create extension if not exists pgtap with schema extensions;
select plan(3);

insert into auth.users (id, aud, role, email) values
  ('1c000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'wr-owner@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1c000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- A monthly task with one completed subtask (pruned on the device) waiting on Anna, followed up twice.
select public.apply_changes('[
  {"id": "cd000000-0000-4000-8000-000000000001", "entity": "task", "row_id": "ed000000-0000-4000-8000-000000000001",
   "edited_at": "2026-11-01T09:00:00Z", "source": "owner",
   "fields": {"title": "monthly budget", "raw_input": "monthly budget", "captured_at": "2026-11-01T09:00:00Z",
              "due_date": "2027-01-11", "repeat_rule": "DTSTART:20270111\nRRULE:FREQ=MONTHLY;INTERVAL=1"}},
  {"id": "cd000000-0000-4000-8000-000000000002", "entity": "task", "row_id": "ed000000-0000-4000-8000-00000000000a",
   "edited_at": "2026-11-01T09:00:00Z", "source": "owner",
   "fields": {"title": "figures from Anna", "raw_input": "figures from Anna", "captured_at": "2026-11-01T09:00:00Z",
              "parent_id": "ed000000-0000-4000-8000-000000000001", "waiting_for": "Anna", "follow_up_on": "2026-11-05",
              "follow_up_count": 2, "followed_up_on": "2026-11-04", "completed_at": "2026-11-06T09:00:00Z"}}
]'::jsonb);

select public.apply_changes('[
  {"id": "cd000000-0000-4000-8000-000000000011", "entity": "task", "row_id": "ed000000-0000-4000-8000-000000000002",
   "edited_at": "2027-01-11T09:00:00Z", "source": "owner",
   "fields": {"title": "monthly budget", "raw_input": "monthly budget", "captured_at": "2027-01-11T09:00:00Z",
              "due_date": "2027-02-11", "repeat_rule": "DTSTART:20270111\nRRULE:FREQ=MONTHLY;INTERVAL=1",
              "repeat_of": "ed000000-0000-4000-8000-000000000001"}}
]'::jsonb);

select results_eq(
  $$ select waiting_for, follow_up_on = sync.default_follow_up(null), follow_up_count, followed_up_on
     from public.tasks where repeat_of = 'ed000000-0000-4000-8000-00000000000a' $$,
  $$ values ('Anna'::text, true, 0, null::date) $$,
  'the added copy still waits on Anna, with the default follow-up and no history');
select is((select field_source ->> 'waiting_for' from public.tasks where repeat_of = 'ed000000-0000-4000-8000-00000000000a'), 'owner',
  'who it waits on stays the owner''s');
select is((select completed_at from public.tasks where repeat_of = 'ed000000-0000-4000-8000-00000000000a'), null::timestamptz,
  'the copy is open');

select * from finish();
rollback;
