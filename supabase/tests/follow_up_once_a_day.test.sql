-- S-11 review F6 (migration 20261228130000): moving the follow-up time later on a day already
-- nudged makes no second follow-up claim for that day.
begin;
create extension if not exists pgtap with schema extensions;
select plan(2);

insert into auth.users (id, aud, role, email) values
  ('1b100000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'fo-owner@example.com');

-- The follow-up time 10 minutes ago, in the owner's zone (Warsaw).
create temporary table l as
  select date_trunc('minute', (now() at time zone 'Europe/Warsaw') - interval '10 minutes') as at;
insert into public.owner_settings (owner_id, follow_up_time, field_edited_at, field_source)
select '1b100000-0000-4000-8000-000000000001', at::time, '{}', '{}' from l;

insert into public.tasks (id, owner_id, title, raw_input, captured_at, waiting_for, follow_up_on)
select 'eb200000-0000-4000-8000-000000000001', '1b100000-0000-4000-8000-000000000001', 'budget', 'budget',
       now() - interval '1 day', 'Anna', l.at::date
from l;

-- S-22: no wrap-up nudge here (it would be claimed at 17:00 on a work day): today is a day off.
insert into public.day_plans (id, owner_id, plan_date, day_off)
select gen_random_uuid(), u.id, sync.owner_today(u.id), true from auth.users u on conflict do nothing;

select jobs.reminders_due(false);
select is((select count(*)::int from public.reminder_sends where kind = 'follow_up'), 1, 'the follow-up is claimed once');

-- The owner moves the follow-up time 5 minutes later, after the nudge.
update public.owner_settings set follow_up_time = (select (at + interval '5 minutes')::time from l)
 where owner_id = '1b100000-0000-4000-8000-000000000001';
select jobs.reminders_due(false);
select is((select count(*)::int from public.reminder_sends where kind = 'follow_up'), 1,
          'a later follow-up time the same day adds no second nudge');

select * from finish();
rollback;
