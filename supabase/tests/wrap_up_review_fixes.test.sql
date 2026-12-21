-- S-22 review fixes: Move to… after a roll-over made on an earlier day (a weekend) replaces it
-- (F1); the wrap-up leaves an undated task whose start date the owner cleared (F5); the first
-- close needs recorded planned tasks (F6); a never-approved work day with a freeze banked uses
-- it (F8). Closing days takes an explicit "today" (2027: Sun 3, Mon 4 … Wed 6 Jan).
begin;
create extension if not exists pgtap with schema extensions;
select plan(11);

insert into auth.users (id, aud, role, email)
values ('25000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'rf-owner@example.com');
insert into public.owner_settings (owner_id, work_days)
values ('25000000-0000-4000-8000-000000000001', '{1,2,3,4,5,6,7}');

create temp table t_ as select sync.owner_today('25000000-0000-4000-8000-000000000001') as d;
grant select on t_ to authenticated;

-- --- F1: a roll-over two days ago (Saturday) moved the task to today (Monday) ----------------

insert into public.tasks (id, owner_id, title, raw_input, captured_at, due_date, field_edited_at, field_source)
values ('e2500000-0000-4000-8000-000000000001', '25000000-0000-4000-8000-000000000001', 'weekend roll-over',
        'weekend roll-over', now() - interval '5 days', (select d from t_),
        jsonb_build_object('due_date', now() - interval '2 days'), jsonb_build_object('due_date', 'ai'));
insert into public.postponements (owner_id, task_id, from_date, to_date, kind, reason, created_at)
values ('25000000-0000-4000-8000-000000000001', 'e2500000-0000-4000-8000-000000000001',
        (select d from t_) - 3, (select d from t_), 'auto', 'Moved from Fri — not done', now() - interval '2 days');

-- Move to… today + 3.
update public.tasks set
  due_date = (select d from t_) + 3,
  field_edited_at = field_edited_at || jsonb_build_object('due_date', now()),
  field_source = field_source || jsonb_build_object('due_date', 'owner')
where id = 'e2500000-0000-4000-8000-000000000001';

select is((select count(*) from public.postponements where task_id = 'e2500000-0000-4000-8000-000000000001'), 1::bigint,
          'Move to… replaces a roll-over made on an earlier day: still one postponement');
select results_eq(
  $$ select kind, to_date - (select d from t_), rescheduled_at is not null from public.postponements
     where task_id = 'e2500000-0000-4000-8000-000000000001' $$,
  $$ values ('auto', 3, true) $$,
  'the roll-over now points at the chosen date and is marked rescheduled');

-- A second move is the owner's own postponement.
update public.tasks set
  due_date = (select d from t_) + 5,
  field_edited_at = field_edited_at || jsonb_build_object('due_date', now())
where id = 'e2500000-0000-4000-8000-000000000001';
select is((select count(*) from public.postponements where task_id = 'e2500000-0000-4000-8000-000000000001'), 2::bigint,
          'a further move adds the owner''s own postponement');

-- A roll-over whose target is not today (the task was moved off it by other means) is not replaced.
insert into public.tasks (id, owner_id, title, raw_input, captured_at, due_date, field_edited_at, field_source)
values ('e2500000-0000-4000-8000-000000000002', '25000000-0000-4000-8000-000000000001', 'rolled to tomorrow',
        'rolled to tomorrow', now() - interval '5 days', (select d from t_) + 1,
        jsonb_build_object('due_date', now() - interval '1 day'), jsonb_build_object('due_date', 'ai'));
insert into public.postponements (owner_id, task_id, from_date, to_date, kind, created_at)
values ('25000000-0000-4000-8000-000000000001', 'e2500000-0000-4000-8000-000000000002',
        (select d from t_) - 1, (select d from t_) + 1, 'auto', now() - interval '1 day');
update public.tasks set
  due_date = (select d from t_) + 4,
  field_edited_at = field_edited_at || jsonb_build_object('due_date', now()),
  field_source = field_source || jsonb_build_object('due_date', 'owner')
where id = 'e2500000-0000-4000-8000-000000000002';
select results_eq(
  $$ select kind::text, rescheduled_at is not null from public.postponements
     where task_id = 'e2500000-0000-4000-8000-000000000002' order by created_at $$,
  $$ values ('auto', false), ('owner', false) $$,
  'moving a task off a date that is not today adds a new postponement');

-- --- F5: the wrap-up leaves a start date the owner cleared ---------------------------------

insert into public.tasks (id, owner_id, title, raw_input, captured_at, field_edited_at, field_source)
values
  ('e2500000-0000-4000-8000-000000000003', '25000000-0000-4000-8000-000000000001', 'start cleared',
   'start cleared', now(), jsonb_build_object('start_date', now()), jsonb_build_object('start_date', 'owner')),
  ('e2500000-0000-4000-8000-000000000004', '25000000-0000-4000-8000-000000000001', 'undated',
   'undated', now(), '{}'::jsonb, '{}'::jsonb);

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"25000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

select is(sync.wrap_up((select d from t_),
            array['e2500000-0000-4000-8000-000000000003', 'e2500000-0000-4000-8000-000000000004']::uuid[], now()),
          1, 'the wrap-up moves one of the two undated tasks');
reset role;
select is((select start_date from public.tasks where id = 'e2500000-0000-4000-8000-000000000003'), null::date,
          'a start date the owner cleared stays clear');
select is((select start_date from public.tasks where id = 'e2500000-0000-4000-8000-000000000004'), (select d from t_) + 1,
          'the other undated task gets the next work day');

-- --- F6: the first close needs an approved plan that recorded planned tasks -----------------

insert into auth.users (id, aud, role, email)
values ('25000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'rf-close@example.com');
insert into public.day_plans (id, owner_id, plan_date, approved_at, planned_ids)
values
  -- Approved before S-22: empty sets.
  ('a2500000-0000-4000-8000-000000000003', '25000000-0000-4000-8000-000000000002', '2027-01-03', '2027-01-03 08:00+01', '{}'),
  -- Approved with a planned task (it doesn't exist, so nothing counts as planned: a hit).
  ('a2500000-0000-4000-8000-000000000004', '25000000-0000-4000-8000-000000000002', '2027-01-04', '2027-01-04 08:00+01',
   array['e2500000-0000-4000-8000-0000000000ff']::uuid[]);

select is(jobs.close_owner_days('25000000-0000-4000-8000-000000000002', '2027-01-04'), 0,
          'the first close skips a day approved before any plan was recorded');
select is(jobs.close_owner_days('25000000-0000-4000-8000-000000000002', '2027-01-05'), 1,
          'and starts from the first day that recorded its planned tasks');

-- --- F8: Tue 5 was never approved; a freeze is banked -------------------------------------

select is(jobs.close_owner_days('25000000-0000-4000-8000-000000000002', '2027-01-06'), 1, 'the next close closes Tuesday');
select results_eq(
  $$ select day, outcome, approved, streak, freezes from public.plan_days
     where owner_id = '25000000-0000-4000-8000-000000000002' order by day $$,
  $$ values ('2027-01-04'::date, 'hit', true, 1, 2), ('2027-01-05'::date, 'freeze', false, 1, 1) $$,
  'a never-approved work day with a freeze banked uses it and keeps the streak'
);

select * from finish();
rollback;
