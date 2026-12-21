-- S-10 review fixes (migration 20261227090000): a repeat copy gets every live subtask (the
-- server adds the ones the device no longer held); an AI change for a missing row is skipped
-- only for a copy's sorted fields; the reminders job purges old pg_cron run history.
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

insert into auth.users (id, aud, role, email) values
  ('1b000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'rf-owner@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1b000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- The original (due 11 Jan) with three subtasks: A completed long ago (pruned on the device),
-- B open, C deleted.
select public.apply_changes('[
  {"id": "cc000000-0000-4000-8000-000000000001", "entity": "task", "row_id": "ec000000-0000-4000-8000-000000000001",
   "edited_at": "2026-11-01T09:00:00Z", "source": "owner",
   "fields": {"title": "monthly review", "raw_input": "monthly review", "captured_at": "2026-11-01T09:00:00Z",
              "due_date": "2027-01-11", "repeat_rule": "DTSTART:20270111\nRRULE:FREQ=MONTHLY;INTERVAL=1"}},
  {"id": "cc000000-0000-4000-8000-000000000002", "entity": "task", "row_id": "ec000000-0000-4000-8000-00000000000a",
   "edited_at": "2026-11-01T09:00:00Z", "source": "owner",
   "fields": {"title": "export numbers", "raw_input": "export numbers", "captured_at": "2026-11-01T09:00:00Z",
              "parent_id": "ec000000-0000-4000-8000-000000000001", "due_date": "2027-01-09",
              "checklist": [{"id": "i1", "text": "csv", "done": true}], "completed_at": "2026-11-02T09:00:00Z"}},
  {"id": "cc000000-0000-4000-8000-000000000003", "entity": "task", "row_id": "ec000000-0000-4000-8000-00000000000b",
   "edited_at": "2026-11-01T09:00:00Z", "source": "owner",
   "fields": {"title": "write summary", "raw_input": "write summary", "captured_at": "2026-11-01T09:00:00Z",
              "parent_id": "ec000000-0000-4000-8000-000000000001"}},
  {"id": "cc000000-0000-4000-8000-000000000004", "entity": "task", "row_id": "ec000000-0000-4000-8000-00000000000c",
   "edited_at": "2026-11-01T09:00:00Z", "source": "owner",
   "fields": {"title": "gone", "raw_input": "gone", "captured_at": "2026-11-01T09:00:00Z",
              "parent_id": "ec000000-0000-4000-8000-000000000001", "deleted_at": "2026-11-01T10:00:00Z"}}
]'::jsonb);

-- The device sends its copy of B first, then the copy (due 11 Feb), then the completion.
select public.apply_changes('[
  {"id": "cc000000-0000-4000-8000-000000000010", "entity": "task", "row_id": "ec000000-0000-4000-8000-0000000000bb",
   "edited_at": "2027-01-11T09:00:00Z", "source": "owner",
   "fields": {"title": "write summary", "raw_input": "write summary", "captured_at": "2027-01-11T09:00:00Z",
              "parent_id": "ec000000-0000-4000-8000-000000000002", "repeat_of": "ec000000-0000-4000-8000-00000000000b"}},
  {"id": "cc000000-0000-4000-8000-000000000011", "entity": "task", "row_id": "ec000000-0000-4000-8000-000000000002",
   "edited_at": "2027-01-11T09:00:00Z", "source": "owner",
   "fields": {"title": "monthly review", "raw_input": "monthly review", "captured_at": "2027-01-11T09:00:00Z",
              "due_date": "2027-02-11", "repeat_rule": "DTSTART:20270111\nRRULE:FREQ=MONTHLY;INTERVAL=1",
              "repeat_of": "ec000000-0000-4000-8000-000000000001"}},
  {"id": "cc000000-0000-4000-8000-000000000012", "entity": "task", "row_id": "ec000000-0000-4000-8000-000000000001",
   "edited_at": "2027-01-11T09:00:01Z", "source": "owner", "fields": {"completed_at": "2027-01-11T09:00:01Z"}}
]'::jsonb);

select results_eq(
  $$ select repeat_of::text, title from public.tasks where parent_id = 'ec000000-0000-4000-8000-000000000002' order by title $$,
  $$ values ('ec000000-0000-4000-8000-00000000000a', 'export numbers'), ('ec000000-0000-4000-8000-00000000000b', 'write summary') $$,
  'the copy has every live subtask: the device''s own copy and the pruned completed one, not the deleted one');
select results_eq(
  $$ select completed_at, due_date, checklist, ai_sorted_at is not null from public.tasks
     where repeat_of = 'ec000000-0000-4000-8000-00000000000a' $$,
  $$ values (null::timestamptz, '2027-02-09'::date, '[{"id": "i1", "text": "csv", "done": false}]'::jsonb, true) $$,
  'the added subtask copy is open, keeps its distance to the due date, has an unchecked checklist and is not sorted again');
select is((select field_source ->> 'title' from public.tasks where repeat_of = 'ec000000-0000-4000-8000-00000000000a'), 'owner',
  'the added copy keeps who set its fields');

-- Another device sends its own copy too: skipped, and no more subtask copies are added.
select public.apply_changes('[
  {"id": "cc000000-0000-4000-8000-000000000020", "entity": "task", "row_id": "ec000000-0000-4000-8000-000000000003",
   "edited_at": "2027-01-11T09:05:00Z", "source": "owner",
   "fields": {"title": "monthly review", "raw_input": "monthly review", "captured_at": "2027-01-11T09:05:00Z",
              "due_date": "2027-02-11", "repeat_of": "ec000000-0000-4000-8000-000000000001"}}
]'::jsonb);
select is((select count(*)::int from public.tasks where repeat_of in ('ec000000-0000-4000-8000-00000000000a', 'ec000000-0000-4000-8000-00000000000b')), 2,
  'a skipped duplicate copy adds no subtask copies');

-- AI change for a missing row: only a copy's sorted fields are skipped quietly.
select lives_ok(
  $$ select public.apply_changes('[{"id": "cc000000-0000-4000-8000-000000000030", "entity": "task", "row_id": "ec000000-0000-4000-8000-000000000003",
       "edited_at": "2027-01-11T09:05:01Z", "source": "ai", "fields": {"list_id": null, "important": true}}]'::jsonb) $$,
  'the AI half of a skipped copy is confirmed quietly');
select throws_ok(
  $$ select public.apply_changes('[{"id": "cc000000-0000-4000-8000-000000000031", "entity": "task", "row_id": "ec000000-0000-4000-8000-000000000099",
       "edited_at": "2027-01-11T09:05:01Z", "source": "ai", "fields": {"title": "renamed"}}]'::jsonb) $$,
  '22023', null, 'any other AI change for a missing task is still refused');
select is((select count(*)::int from public.tasks where id = 'ec000000-0000-4000-8000-000000000003'), 0, 'nothing was created for it');

reset role;

-- pg_cron run history older than a week is purged on the heartbeat.
insert into cron.job_run_details (jobid, runid, job_pid, database, username, command, status, return_message, start_time, end_time)
values (999901, 999901, 1, 'postgres', 'postgres', 'select 1', 'succeeded', '1 row', now() - interval '8 days', now() - interval '8 days'),
       (999902, 999902, 1, 'postgres', 'postgres', 'select 1', 'succeeded', '1 row', now() - interval '1 day', now() - interval '1 day');
-- S-22: no wrap-up nudge here (it would be claimed at 17:00 on a work day): today is a day off.
insert into public.day_plans (id, owner_id, plan_date, day_off)
select gen_random_uuid(), u.id, sync.owner_today(u.id), true from auth.users u on conflict do nothing;

select lives_ok($$ select jobs.reminders_due(true) $$, 'the heartbeat runs');
select results_eq($$ select runid from cron.job_run_details where runid in (999901, 999902) $$, $$ values (999902::bigint) $$,
  'run history older than a week is gone; newer stays');

select * from finish();
rollback;
