-- S-11 phase 3: follow-up nudges (migration 20261228100000). The reminders job claims a
-- waiting task's follow-up on its day at the owner's follow-up time, once; never for a task
-- that is not waiting, done or deleted; a reminder at the same moment is claimed too; the
-- sender gets the kind.
begin;
create extension if not exists pgtap with schema extensions;
select plan(6);

insert into auth.users (id, aud, role, email) values
  ('1b000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'fu-owner@example.com');

-- Start from an empty send log: the local stack's own cron may have claimed real nudges
-- (e.g. the seeded owner's 17:00 wrap-up). Rolled back with the test.
delete from public.reminder_sends;

-- The follow-up time 5 minutes ago, in the owner's zone (Warsaw).
create temporary table l as
  select date_trunc('minute', (now() at time zone 'Europe/Warsaw') - interval '5 minutes') as at;
insert into public.owner_settings (owner_id, follow_up_time, field_edited_at, field_source)
select '1b000000-0000-4000-8000-000000000001', at::time, '{}', '{}' from l;

insert into public.tasks (id, owner_id, title, raw_input, captured_at, waiting_for, follow_up_on, completed_at, deleted_at, due_date, due_time, reminders)
select v.id::uuid, '1b000000-0000-4000-8000-000000000001', v.title, v.title, now() - interval '1 day',
       v.waiting, l.at::date + v.shift, v.completed, v.deleted, v.due, v.due_time, v.reminders::jsonb
from l, (values
  ('eb100000-0000-4000-8000-000000000001', 'due today',   'Anna', 0, null::timestamptz, null::timestamptz, null::date, null::time, '[]'),
  ('eb100000-0000-4000-8000-000000000002', 'tomorrow',    'Ben',  1, null, null, null, null, '[]'),
  ('eb100000-0000-4000-8000-000000000003', 'done',        'Cleo', 0, now(), null, null, null, '[]'),
  ('eb100000-0000-4000-8000-000000000004', 'deleted',     'Dan',  0, null, now(), null, null, '[]')
) as v(id, title, waiting, shift, completed, deleted, due, due_time, reminders);

-- A waiting task with a reminder at the very same moment.
insert into public.tasks (id, owner_id, title, raw_input, captured_at, waiting_for, follow_up_on, due_date, due_time, reminders)
select 'eb100000-0000-4000-8000-000000000005', '1b000000-0000-4000-8000-000000000001', 'both', 'both', now() - interval '1 day',
       'Eve', l.at::date, l.at::date, l.at::time, '[{"minutes": 0}]'
from l;

-- S-22: no wrap-up nudge here (it would be claimed at 17:00 on a work day): today is a day off.
insert into public.day_plans (id, owner_id, plan_date, day_off)
select gen_random_uuid(), u.id, sync.owner_today(u.id), true from auth.users u on conflict do nothing;

select jobs.reminders_due(false);
select results_eq(
  $$ select task_id::text, kind from public.reminder_sends order by task_id, kind $$,
  $$ values ('eb100000-0000-4000-8000-000000000001', 'follow_up'),
            ('eb100000-0000-4000-8000-000000000005', 'follow_up'),
            ('eb100000-0000-4000-8000-000000000005', 'reminder') $$,
  'today''s follow-ups are claimed, with a reminder at the same moment; not tomorrow''s, done or deleted');

select is((select fire_at from public.reminder_sends where task_id = 'eb100000-0000-4000-8000-000000000001'),
          (select at at time zone 'Europe/Warsaw' from l), 'at the owner''s follow-up time in their zone');

select jobs.reminders_due(false);
select is((select count(*)::int from public.reminder_sends), 3, 'a second run claims nothing twice');

select is((select count(*)::int from public.take_reminder_claims() c where c.kind = 'follow_up'), 2, 'the sender gets the kind');

-- Not waiting any more: nothing new is claimed for the next follow-up day.
update public.tasks set waiting_for = null, follow_up_on = null where id = 'eb100000-0000-4000-8000-000000000001';
delete from public.reminder_sends where task_id = 'eb100000-0000-4000-8000-000000000001';
select jobs.reminders_due(false);
select is((select count(*)::int from public.reminder_sends where task_id = 'eb100000-0000-4000-8000-000000000001'), 0,
  'a task no longer waiting gets no follow-up');

select ok(not has_function_privilege('authenticated', 'public.take_reminder_claims()', 'EXECUTE'), 'only the server takes claims');

select * from finish();
rollback;
