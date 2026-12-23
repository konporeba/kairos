-- S-10 phase 2: the reminders job (migration 20261225110000). Claims each moment that just
-- passed once, ignores old moments and done tasks, retries stale claims, gives up after 3
-- attempts, reports set-up problems and failed deliveries in job_runs, and only the server
-- may run it. Parity of the moments themselves is in reminders.test.sql.
begin;
create extension if not exists pgtap with schema extensions;
select plan(17);

insert into auth.users (id, aud, role, email) values
  ('1a000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'rj-owner@example.com');

-- Start from an empty send log: the local stack's own cron may have claimed real nudges
-- (e.g. the seeded owner's 17:00 wrap-up). Rolled back with the test.
delete from public.reminder_sends;

select ok((select relrowsecurity from pg_class where oid = 'public.reminder_sends'::regclass), 'reminder_sends has RLS');

-- Tasks due relative to now, in the owner's zone (Warsaw: no settings row).
create temporary table due_at as
  select (now() at time zone 'Europe/Warsaw') as local_now;

insert into public.tasks (id, owner_id, title, raw_input, captured_at, due_date, due_time, reminders, completed_at)
select v.id::uuid, '1a000000-0000-4000-8000-000000000001', v.title, v.title, now() - interval '1 day',
       (l - v.ago)::date, date_trunc('minute', (l - v.ago))::time, '[{"minutes": 0}]', v.completed
from due_at, (values
  ('ea100000-0000-4000-8000-000000000001', 'just passed',  interval '5 minutes',  null::timestamptz),
  ('ea100000-0000-4000-8000-000000000002', 'too old',      interval '30 minutes', null),
  ('ea100000-0000-4000-8000-000000000003', 'done',         interval '5 minutes',  now()),
  ('ea100000-0000-4000-8000-000000000004', 'not yet',      interval '-10 minutes', null)
) as v(id, title, ago, completed), lateral (select local_now as l) x;

-- S-22: no wrap-up nudge here (it would be claimed at 17:00 on a work day): today is a day off.
insert into public.day_plans (id, owner_id, plan_date, day_off)
select gen_random_uuid(), u.id, sync.owner_today(u.id), true from auth.users u on conflict do nothing;

select jobs.reminders_due(false);
select results_eq(
  $$ select task_id::text, status, attempts from public.reminder_sends $$,
  $$ values ('ea100000-0000-4000-8000-000000000001', 'claimed', 1) $$,
  'only the moment that just passed on an open task is claimed');

select jobs.reminders_due(false);
select is((select count(*)::int from public.reminder_sends), 1, 'a second run claims nothing twice');

select is((select count(*)::int from net.http_request_queue where url like '%/send-reminders'), 1,
  'the sender is called once, only when something was claimed');

-- The sender takes each claim once.
select is((select count(*)::int from public.take_reminder_claims()), 1, 'the sender takes the claim');
select is((select count(*)::int from public.take_reminder_claims()), 0, 'a second call takes nothing');

-- A claim the sender did not finish in 5 minutes is retried.
update public.reminder_sends set claimed_at = now() - interval '6 minutes';
select jobs.reminders_due(false);
select results_eq(
  $$ select status, attempts, claimed_at = now() from public.reminder_sends $$,
  $$ values ('claimed', 2, true) $$,
  'a stale claim is retried');

-- After 3 attempts it is failed, and the heartbeat reports it.
update public.reminder_sends set claimed_at = now() - interval '6 minutes', attempts = 3;
select jobs.reminders_due(true);
select results_eq(
  $$ select status, finished_at is not null from public.reminder_sends $$,
  $$ values ('failed', true) $$,
  'after 3 attempts the claim is failed');
select results_eq(
  $$ select status, detail from public.job_runs where job_name = 'reminders' and owner_id = '1a000000-0000-4000-8000-000000000001' $$,
  $$ values ('failed', '1 reminder not delivered in the last hour') $$,
  'the heartbeat reports the failed reminder');

-- With nothing failed, the heartbeat is ok; without the heartbeat minute nothing is written.
update public.reminder_sends set finished_at = now() - interval '2 hours';
delete from public.job_runs;
select jobs.reminders_due(false);
select is((select count(*)::int from public.job_runs where owner_id = '1a000000-0000-4000-8000-000000000001'), 0, 'no row outside the heartbeat minute');
select jobs.reminders_due(true);
select results_eq(
  $$ select status, detail from public.job_runs where job_name = 'reminders' and owner_id = '1a000000-0000-4000-8000-000000000001' $$,
  $$ values ('ok', 'Checking reminders every minute') $$,
  'the heartbeat is ok when nothing failed');

-- Moving the due date gives a new moment, claimed again.
update public.tasks set due_time = due_time - interval '1 minute' where id = 'ea100000-0000-4000-8000-000000000001';
select jobs.reminders_due(false);
select is((select count(*)::int from public.reminder_sends), 2, 'a new moment after a date change is claimed');

-- Missing set-up: a failed run right away.
delete from vault.secrets where name = 'kairos_send_reminders_url';
delete from public.job_runs;
update public.tasks set due_time = due_time - interval '1 minute' where id = 'ea100000-0000-4000-8000-000000000001';
select jobs.reminders_due(false);
select results_eq(
  $$ select status, detail from public.job_runs where job_name = 'reminders' and owner_id = '1a000000-0000-4000-8000-000000000001' $$,
  $$ values ('failed', 'Not set up: Vault secrets kairos_send_reminders_url and kairos_cron_secret are missing') $$,
  'missing Vault secrets are reported');

-- The owner can read their sends, not write them, and cannot run the job.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1a000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select ok((select count(*) from public.reminder_sends) >= 2, 'the owner reads their sends');
select throws_ok($$ delete from public.reminder_sends $$, '42501', null, 'the owner cannot delete sends');
select throws_ok($$ select jobs.reminders_due(true) $$, '42501', null, 'the device cannot run the job');
select throws_ok($$ select * from public.take_reminder_claims() $$, '42501', null, 'the device cannot take claims');

select * from finish();
rollback;
