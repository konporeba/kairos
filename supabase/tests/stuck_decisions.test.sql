-- S-21 phase 1: the owner's stuck decision (tasks.stuck_decided_at) and its stamp past the
-- postponement the same save records. One transaction: now() is the same everywhere, so the
-- "postponements of this transaction" are those created at now().
begin;
create extension if not exists pgtap with schema extensions;
select plan(11);

insert into auth.users (id, aud, role, email)
values
  ('17000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'sd-owner@example.com'),
  ('17000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'sd-other@example.com');

create temp table today_ as select sync.owner_today('17000000-0000-4000-8000-000000000001') as d;
grant select on today_ to authenticated;

insert into public.tasks (id, owner_id, title, raw_input, captured_at, due_date, field_edited_at, field_source)
select v.id::uuid, v.owner::uuid, v.title, v.title, now() - interval '10 days', (select d from today_),
       jsonb_build_object('captured_at', now() - interval '10 days', 'due_date', now() - interval '10 days'),
       jsonb_build_object('captured_at', 'owner', 'due_date', 'owner')
from (values
  ('e7000000-0000-4000-8000-000000000001', '17000000-0000-4000-8000-000000000001', 'keep as is'),
  ('e7000000-0000-4000-8000-000000000002', '17000000-0000-4000-8000-000000000001', 'book a slot'),
  ('e7000000-0000-4000-8000-000000000003', '17000000-0000-4000-8000-000000000001', 'book on roll-over day'),
  ('e7000000-0000-4000-8000-000000000004', '17000000-0000-4000-8000-000000000001', 'decided offline, rolled over since'),
  ('e7000000-0000-4000-8000-000000000021', '17000000-0000-4000-8000-000000000002', 'other owner')
) as v(id, owner, title);

-- Another device already decided later on task 5 (its stamp wins over this push's decision).
insert into public.tasks (id, owner_id, title, raw_input, captured_at, due_date, stuck_decided_at, field_edited_at, field_source)
values ('e7000000-0000-4000-8000-000000000005', '17000000-0000-4000-8000-000000000001', 'decided later elsewhere', 'decided later elsewhere',
        now() - interval '10 days', (select d from today_), now() - interval '30 minutes',
        jsonb_build_object('captured_at', now() - interval '10 days', 'due_date', now() - interval '10 days', 'stuck_decided_at', now() - interval '30 minutes'),
        jsonb_build_object('captured_at', 'owner', 'due_date', 'owner', 'stuck_decided_at', 'owner'));

-- Roll-overs (written by the job, before this save): a few minutes ago onto today for task 3, and
-- one made while task 4's decision waited offline.
insert into public.postponements (owner_id, task_id, from_date, to_date, kind, created_at)
values
  ('17000000-0000-4000-8000-000000000001', 'e7000000-0000-4000-8000-000000000003', (select d from today_) - 1, (select d from today_), 'auto', now() - interval '2 minutes'),
  ('17000000-0000-4000-8000-000000000001', 'e7000000-0000-4000-8000-000000000004', (select d from today_) - 1, (select d from today_), 'auto', now() - interval '2 hours');

select has_column('public', 'tasks', 'stuck_decided_at', 'tasks has stuck_decided_at');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"17000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

select public.apply_changes(jsonb_build_array(
  -- Keep as is: the stamp only.
  jsonb_build_object('id', 'c7000000-0000-4000-8000-000000000001', 'entity', 'task', 'row_id', 'e7000000-0000-4000-8000-000000000001',
    'edited_at', now() - interval '1 hour', 'source', 'owner',
    'fields', jsonb_build_object('stuck_decided_at', now() - interval '1 hour')),
  -- Book a slot 3 days on: start, and the due date moved with it (an owner postponement).
  jsonb_build_object('id', 'c7000000-0000-4000-8000-000000000002', 'entity', 'task', 'row_id', 'e7000000-0000-4000-8000-000000000002',
    'edited_at', now() - interval '1 hour', 'source', 'owner',
    'fields', jsonb_build_object('start_date', (select d from today_) + 3, 'start_time', '10:00', 'due_date', (select d from today_) + 3,
                                 'stuck_decided_at', now() - interval '1 hour')),
  -- Book a slot on the day of a roll-over: Move to… semantics, the roll-over is rewritten.
  jsonb_build_object('id', 'c7000000-0000-4000-8000-000000000003', 'entity', 'task', 'row_id', 'e7000000-0000-4000-8000-000000000003',
    'edited_at', now() - interval '1 minute', 'source', 'owner',
    'fields', jsonb_build_object('start_date', (select d from today_) + 2, 'start_time', '09:00', 'due_date', (select d from today_) + 2,
                                 'stuck_decided_at', now() - interval '1 minute')),
  -- Book a slot whose decision loses to the later one from another device.
  jsonb_build_object('id', 'c7000000-0000-4000-8000-000000000005', 'entity', 'task', 'row_id', 'e7000000-0000-4000-8000-000000000005',
    'edited_at', now() - interval '1 hour', 'source', 'owner',
    'fields', jsonb_build_object('start_date', (select d from today_) + 2, 'start_time', '10:00', 'due_date', (select d from today_) + 2,
                                 'stuck_decided_at', now() - interval '1 hour')),
  -- Decided yesterday on a device that was offline; the night's roll-over came after it.
  jsonb_build_object('id', 'c7000000-0000-4000-8000-000000000004', 'entity', 'task', 'row_id', 'e7000000-0000-4000-8000-000000000004',
    'edited_at', now() - interval '1 day', 'source', 'owner',
    'fields', jsonb_build_object('stuck_decided_at', now() - interval '1 day'))
));

select is(
  (select stuck_decided_at from public.tasks where id = 'e7000000-0000-4000-8000-000000000001'),
  now() - interval '1 hour',
  'keep as is stores the time the owner decided'
);
select is(
  (select field_source ->> 'stuck_decided_at' from public.tasks where id = 'e7000000-0000-4000-8000-000000000001'),
  'owner',
  'the decision is stamped as the owner''s'
);

select results_eq(
  $$ select kind, to_date - from_date from public.postponements where task_id = 'e7000000-0000-4000-8000-000000000002' $$,
  $$ values ('owner', 3) $$,
  'booking a slot 3 days on records one owner postponement'
);
select ok(
  (select t.stuck_decided_at >= max(p.created_at)
   from public.tasks t join public.postponements p on p.task_id = t.id
   where t.id = 'e7000000-0000-4000-8000-000000000002' group by t.stuck_decided_at),
  'the decision is moved past the postponement its own save recorded'
);

select results_eq(
  $$ select count(*)::int, bool_and(rescheduled_at is not null), max(to_date) - (select d from today_)
     from public.postponements where task_id = 'e7000000-0000-4000-8000-000000000003' $$,
  $$ values (1, true, 2) $$,
  'booking on the day of a roll-over rewrites that roll-over instead of adding one'
);
select ok(
  (select t.stuck_decided_at >= max(p.created_at)
   from public.tasks t join public.postponements p on p.task_id = t.id
   where t.id = 'e7000000-0000-4000-8000-000000000003' group by t.stuck_decided_at),
  'after a roll-over-day booking the decision is still the newest'
);

select ok(
  (select t.stuck_decided_at < max(p.created_at)
   from public.tasks t join public.postponements p on p.task_id = t.id
   where t.id = 'e7000000-0000-4000-8000-000000000004' group by t.stuck_decided_at),
  'a roll-over made while the decision waited offline stays newer than it'
);

select ok(
  (select t.stuck_decided_at >= max(p.created_at)
   from public.tasks t join public.postponements p on p.task_id = t.id
   where t.id = 'e7000000-0000-4000-8000-000000000005' group by t.stuck_decided_at),
  'a booking whose decision lost to a later one from another device is still covered'
);

select throws_ok(
  $$ select public.apply_changes(jsonb_build_array(jsonb_build_object(
       'id', 'c7000000-0000-4000-8000-000000000011', 'entity', 'task', 'row_id', 'e7000000-0000-4000-8000-000000000001',
       'edited_at', now(), 'source', 'ai', 'fields', jsonb_build_object('stuck_decided_at', now())))) $$,
  '22023', null, 'the AI may not set the stuck decision'
);

select throws_ok(
  $$ select public.apply_changes(jsonb_build_array(jsonb_build_object(
       'id', 'c7000000-0000-4000-8000-000000000021', 'entity', 'task', 'row_id', 'e7000000-0000-4000-8000-000000000021',
       'edited_at', now(), 'source', 'owner', 'fields', jsonb_build_object('stuck_decided_at', now())))) $$,
  '22023', null, 'another owner''s task cannot be decided on'
);

reset role;
select * from finish();
rollback;
