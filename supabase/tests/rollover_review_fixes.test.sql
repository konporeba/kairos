-- S-06 review fixes: an invalid stored time zone falls back to Europe/Warsaw everywhere (F2), the
-- roll-over's run log has real finish times (F7), and the device cannot delete a postponement (F9).
begin;
create extension if not exists pgtap with schema extensions;
select plan(6);

insert into auth.users (id, aud, role, email)
values ('17000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'rf-owner@example.com');
insert into public.owner_settings (owner_id, time_zone) values ('17000000-0000-4000-8000-000000000001', 'Mars/Olympus')
on conflict (owner_id) do update set time_zone = excluded.time_zone;

select is(sync.owner_time_zone('17000000-0000-4000-8000-000000000001'), 'Europe/Warsaw', 'an unknown zone falls back to Europe/Warsaw');
select is(sync.owner_today('17000000-0000-4000-8000-000000000001'), (now() at time zone 'Europe/Warsaw')::date, 'today is read in Europe/Warsaw then');

create temp table today_ as select sync.owner_today('17000000-0000-4000-8000-000000000001') as d;
grant select on today_ to authenticated;

insert into public.tasks (id, owner_id, title, raw_input, captured_at, due_date, field_edited_at, field_source)
values ('d7000000-0000-4000-8000-000000000001', '17000000-0000-4000-8000-000000000001', 'overdue', 'overdue',
        now() - interval '2 days', (select d from today_) - 1,
        jsonb_build_object('captured_at', now() - interval '2 days', 'due_date', now() - interval '2 days'),
        jsonb_build_object('captured_at', 'owner', 'due_date', 'owner'));
-- S-22: the roll-over moves to the next work day; every day is a work day here, so these
-- expectations (moved to today) hold on any weekday.
insert into public.owner_settings (owner_id, work_days) select u.id, '{1,2,3,4,5,6,7}' from auth.users u
on conflict (owner_id) do update set work_days = excluded.work_days;
select jobs.rollover_owner('17000000-0000-4000-8000-000000000001');
select jobs.rollover_overdue();
select ok(
  (select bool_and(finished_at >= started_at) from public.job_runs where job_name = 'rollover'),
  'roll-over runs finish after they start'
);

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"17000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select lives_ok(
  $$ select public.apply_changes(jsonb_build_array(jsonb_build_object(
       'id', 'c7000000-0000-4000-8000-000000000001', 'entity', 'task', 'row_id', 'd7000000-0000-4000-8000-000000000001',
       'edited_at', now() + interval '1 hour', 'source', 'owner', 'fields', jsonb_build_object('due_date', (select d from today_) + 3)))) $$,
  'Move to… saves with an unknown zone stored'
);
select results_eq(
  $$ select count(*)::int, min(kind), bool_and(rescheduled_at is not null), min(to_date - from_date)
     from public.postponements where task_id = 'd7000000-0000-4000-8000-000000000001' $$,
  $$ values (1, 'auto', true, 4) $$,
  'and replaces the roll-over as one postponement'
);
select throws_ok(
  $$ delete from public.postponements where task_id = 'd7000000-0000-4000-8000-000000000001' $$,
  '42501', null, 'the device cannot delete postponements'
);

select * from finish();
rollback;
