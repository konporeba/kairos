-- S-02 phase 2: importance/urgency, start date/time and duration in apply_changes, and the
-- translation of an S-01 priority sent by an older app version.
begin;
create extension if not exists pgtap with schema extensions;
select plan(12);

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

-- Older app versions still send priority: translated to marks.
select lives_ok(
  $$ select public.apply_changes('[
       {"id": "c2000000-0000-4000-8000-000000000004", "entity": "task", "row_id": "b1000000-0000-4000-8000-000000000003",
        "edited_at": "2026-12-15T10:00:00Z", "source": "owner",
        "fields": {"title": "high", "raw_input": "high !!!", "captured_at": "2026-12-15T10:00:00Z", "priority": 3}},
       {"id": "c2000000-0000-4000-8000-000000000005", "entity": "task", "row_id": "b1000000-0000-4000-8000-000000000004",
        "edited_at": "2026-12-15T10:00:00Z", "source": "owner",
        "fields": {"title": "none", "raw_input": "none", "captured_at": "2026-12-15T10:00:00Z", "priority": 0}}
     ]'::jsonb) $$,
  'an old-shape capture with priority runs'
);

select results_eq(
  $$ select important, urgent, field_source ->> 'important' from public.tasks where id = 'b1000000-0000-4000-8000-000000000003' $$,
  $$ values (true, true, 'owner') $$,
  'priority 3 becomes important + urgent'
);

select ok(
  (select important is null and urgent is null and not (field_edited_at ? 'important') and not (field_edited_at ? 'urgent')
   from public.tasks where id = 'b1000000-0000-4000-8000-000000000004'),
  'a new task with priority 0 marks nothing (left free for the AI)'
);

select lives_ok(
  $$ select public.apply_task_changes('[
       {"id": "c2000000-0000-4000-8000-000000000006", "task_id": "b1000000-0000-4000-8000-000000000004",
        "edited_at": "2026-12-15T11:00:00Z", "fields": {"priority": 2}},
       {"id": "c2000000-0000-4000-8000-000000000007", "task_id": "b1000000-0000-4000-8000-000000000003",
        "edited_at": "2026-12-15T11:00:00Z", "fields": {"priority": 1}}
     ]'::jsonb) $$,
  'the S-01 wrapper accepts a priority edit'
);

select results_eq(
  $$ select title, important, urgent from public.tasks
     where id in ('b1000000-0000-4000-8000-000000000003', 'b1000000-0000-4000-8000-000000000004') order by title $$,
  $$ values ('high', false, null::boolean), ('none', true, null::boolean) $$,
  'priority 2 → important; priority 1 → not important, urgency back to automatic'
);

select lives_ok(
  $$ select public.apply_changes('[{"id": "c2000000-0000-4000-8000-000000000008", "entity": "task",
       "row_id": "b1000000-0000-4000-8000-000000000004", "edited_at": "2026-12-15T12:00:00Z", "source": "owner",
       "fields": {"priority": 0}}]'::jsonb) $$,
  'an old-shape edit to priority 0 runs'
);

select results_eq(
  $$ select important, urgent from public.tasks where id = 'b1000000-0000-4000-8000-000000000004' $$,
  $$ values (null::boolean, null::boolean) $$,
  'an edit to priority 0 clears both marks'
);

select * from finish();
rollback;
