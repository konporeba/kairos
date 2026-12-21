-- S-22 phase 4: the wrap-up nudge (migration 20270101100000). The reminders job claims one
-- wrap_up moment per owner and work day at the owner's work-day end, without a task; never on a
-- rest day, a day already wrapped up or off, or once claimed that day.
begin;
create extension if not exists pgtap with schema extensions;
select plan(8);

insert into auth.users (id, aud, role, email) values
  ('24000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'wp-due@example.com'),
  ('24000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'wp-wrapped@example.com'),
  ('24000000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'wp-off@example.com'),
  ('24000000-0000-4000-8000-000000000004', 'authenticated', 'authenticated', 'wp-rest@example.com'),
  ('24000000-0000-4000-8000-000000000005', 'authenticated', 'authenticated', 'wp-long-ago@example.com');

-- Work end 5 minutes ago in Warsaw (30 minutes ago for owner 5); every day a work day except
-- for owner 4, whose only work day is tomorrow's weekday.
create temporary table l as
  select date_trunc('minute', (now() at time zone 'Europe/Warsaw') - interval '5 minutes') as at;
insert into public.owner_settings (owner_id, work_start, work_end, work_days, field_edited_at, field_source)
select u.id::uuid, time '00:00',
       case when u.id = '24000000-0000-4000-8000-000000000005' then (l.at - interval '25 minutes')::time else l.at::time end,
       case when u.id = '24000000-0000-4000-8000-000000000004'
            then array[extract(isodow from l.at::date + 1)::smallint] else '{1,2,3,4,5,6,7}'::smallint[] end,
       '{}', '{}'
from l, (values ('24000000-0000-4000-8000-000000000001'), ('24000000-0000-4000-8000-000000000002'),
                ('24000000-0000-4000-8000-000000000003'), ('24000000-0000-4000-8000-000000000004'),
                ('24000000-0000-4000-8000-000000000005')) as u(id);

insert into public.day_plans (id, owner_id, plan_date, wrapped_at, day_off)
select gen_random_uuid(), v.owner::uuid, l.at::date, v.wrapped, v.off
from l, (values ('24000000-0000-4000-8000-000000000002', now(), false),
                ('24000000-0000-4000-8000-000000000003', null::timestamptz, true)) as v(owner, wrapped, off);

insert into public.tasks (id, owner_id, title, raw_input, captured_at)
values ('e2400000-0000-4000-8000-000000000001', '24000000-0000-4000-8000-000000000002', 'a task', 'a task', now());

select jobs.reminders_due(false);
select results_eq(
  $$ select owner_id::text, kind, task_id from public.reminder_sends where owner_id::text like '24000000-%' $$,
  $$ values ('24000000-0000-4000-8000-000000000001', 'wrap_up', null::uuid) $$,
  'only the owner whose work day just ended gets a wrap-up claim (not wrapped up, off, a rest day or long ago), without a task');
select is((select fire_at from public.reminder_sends where owner_id = '24000000-0000-4000-8000-000000000001'),
          (select at at time zone 'Europe/Warsaw' from l), 'at the owner''s work-day end in their zone');

select jobs.reminders_due(false);
select is((select count(*)::int from public.reminder_sends where owner_id::text like '24000000-%'), 1, 'a second run claims nothing twice');

-- Work end moved later (still in the window) after the nudge: no second one that day.
update public.owner_settings set work_end = (select at + interval '3 minutes' from l)::time
where owner_id = '24000000-0000-4000-8000-000000000001';
select jobs.reminders_due(false);
select is((select count(*)::int from public.reminder_sends where owner_id::text like '24000000-%'), 1, 'one nudge a day');

select results_eq(
  $$ select kind, task_id from public.take_reminder_claims() where owner_id = '24000000-0000-4000-8000-000000000001' $$,
  $$ values ('wrap_up', null::uuid) $$,
  'the sender takes the claim with its kind and no task');

select throws_ok(
  $$ insert into public.reminder_sends (owner_id, task_id, kind, fire_at)
     values ('24000000-0000-4000-8000-000000000002', null, 'reminder', now()) $$,
  '23514', null, 'a reminder needs a task');
select throws_ok(
  $$ insert into public.reminder_sends (owner_id, task_id, kind, fire_at)
     values ('24000000-0000-4000-8000-000000000002', 'e2400000-0000-4000-8000-000000000001', 'wrap_up', now()) $$,
  '23514', null, 'a wrap-up has no task');
select throws_ok(
  $$ insert into public.reminder_sends (owner_id, task_id, kind, fire_at)
     select owner_id, null, 'wrap_up', fire_at from public.reminder_sends where owner_id = '24000000-0000-4000-8000-000000000001' $$,
  '23505', null, 'a wrap-up moment is unique per owner');

select * from finish();
rollback;
