-- S-02 phase 2: importance/urgency, start date/time and duration in apply_changes; phase 5:
-- the S-01 priority and its write path are gone.
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

insert into auth.users (id, aud, role, email)
values ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'test-owner@example.com');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

-- New fields on insert; a capture that marks nothing stamps nothing for the marks.
select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c2000000-0000-4000-8000-000000000001", "entity": "task",
        "row_id": "b1000000-0000-4000-8000-000000000001",
        "edited_at": "2026-12-15T10:00:00Z", "source": "owner",
        "fields": {"title": "report", "raw_input": "report fri !!", "captured_at": "2026-12-15T10:00:00Z",
                   "important": true, "start_date": "2026-12-16", "start_time": "09:00", "duration_minutes": 45}},
       {"id": "c2000000-0000-4000-8000-000000000002", "entity": "task",
        "row_id": "b1000000-0000-4000-8000-000000000002",
        "edited_at": "2026-12-15T10:00:00Z", "source": "owner",
        "fields": {"title": "plain", "raw_input": "plain", "captured_at": "2026-12-15T10:00:00Z", "duration_minutes": 0}}
     ]'::jsonb) $$,
  'apply_changes takes the new task fields'
);

select results_eq(
  $$ select important, urgent, start_date::text, start_time::text, duration_minutes
     from public.tasks where id = 'b1000000-0000-4000-8000-000000000001' $$,
  $$ values (true, null::boolean, '2026-12-16', '09:00:00', 45) $$,
  'importance, start and duration are stored; urgency stays automatic'
);

select is(
  (select duration_minutes from public.tasks where id = 'b1000000-0000-4000-8000-000000000002'),
  null,
  'a non-positive duration is normalised to none, not refused'
);

-- Clearing the start date clears its time, even when the time is sent too.
select lives_ok(
  $$ select public.apply_changes('[{"id": "c2000000-0000-4000-8000-000000000003", "entity": "task",
       "row_id": "b1000000-0000-4000-8000-000000000001", "edited_at": "2026-12-15T11:00:00Z", "source": "owner",
       "fields": {"start_date": null, "start_time": "10:00", "urgent": false, "duration_minutes": -5}}]'::jsonb) $$,
  'an edit clears the start date'
);

select results_eq(
  $$ select start_date, start_time, urgent, duration_minutes from public.tasks where id = 'b1000000-0000-4000-8000-000000000001' $$,
  $$ values (null::date, null::time, false, null::integer) $$,
  'no start date means no start time; urgency override and duration clear'
);

-- The S-01 compatibility layer is gone (phase 5 cleanup): priority is no longer a task field.
select throws_ok(
  $$ select public.apply_changes('[{"id": "c2000000-0000-4000-8000-000000000004", "entity": "task",
       "row_id": "b1000000-0000-4000-8000-000000000003", "edited_at": "2026-12-15T10:00:00Z", "source": "owner",
       "fields": {"title": "high", "raw_input": "high !!!", "captured_at": "2026-12-15T10:00:00Z", "priority": 3}}]'::jsonb) $$,
  '22023',
  'unknown task field: priority',
  'a change carrying the S-01 priority is refused'
);
select hasnt_column('public', 'tasks', 'priority', 'tasks.priority is dropped');
select hasnt_function('public', 'apply_task_changes', array['jsonb'], 'the S-01 write path is dropped');
select hasnt_function('sync', 'task_priority_fields', 'the priority translation is dropped');

select * from finish();
rollback;
