-- S-26 phase 1: the estimate in force at completion. The owner's device sends it with the
-- completion; odd values are cleaned to null, the AI is refused, and other owners see nothing.
begin;
create extension if not exists pgtap with schema extensions;
select plan(11);

insert into auth.users (id, aud, role, email)
values
  ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'test-owner@example.com'),
  ('22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'test-other@example.com');

-- One change, as the device sends it.
create function pg_temp.change(row_id text, fields jsonb, edited_at text default '2027-01-05T09:00:00Z', source text default 'owner')
returns jsonb language sql as $$
  select public.apply_changes(jsonb_build_array(jsonb_build_object(
    'id', gen_random_uuid(), 'entity', 'task', 'row_id', row_id, 'edited_at', edited_at, 'source', source, 'fields', fields)))
$$;
create function pg_temp.snapshot(task uuid)
returns text language sql as $$
  select coalesce(t.completed_estimate_minutes::text, 'null') || ' ' || coalesce(t.completed_estimate_source, 'null')
  from public.tasks t where t.id = task
$$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

select pg_temp.change('a1000000-0000-4000-8000-000000000001', '{"title": "Report", "raw_input": "Report", "captured_at": "2027-01-05T08:00:00Z"}', '2027-01-05T08:00:00Z');
select pg_temp.change('a1000000-0000-4000-8000-000000000002', '{"title": "Call", "raw_input": "Call", "captured_at": "2027-01-05T08:00:00Z"}', '2027-01-05T08:00:00Z');

-- The owner completes with the snapshot, in the same change.
select pg_temp.change('a1000000-0000-4000-8000-000000000001',
  '{"completed_at": "2027-01-05T09:00:00Z", "completed_estimate_minutes": 45, "completed_estimate_source": "owner"}');
select is(pg_temp.snapshot('a1000000-0000-4000-8000-000000000001'), '45 owner', 'the owner stores the snapshot with the completion');
select is((select completed_at from public.tasks where id = 'a1000000-0000-4000-8000-000000000001'),
  '2027-01-05T09:00:00Z'::timestamptz, 'and the completion itself');

-- A new task arriving already completed (captured and completed offline) keeps it too.
select pg_temp.change('a1000000-0000-4000-8000-000000000003',
  '{"title": "Pay", "raw_input": "Pay", "captured_at": "2027-01-05T08:00:00Z", "completed_at": "2027-01-05T09:00:00Z",
    "completed_estimate_minutes": 25, "completed_estimate_source": "learned"}');
select is(pg_temp.snapshot('a1000000-0000-4000-8000-000000000003'), '25 learned', 'a new completed task keeps its snapshot');

-- Odd values are cleaned, never refused.
select pg_temp.change('a1000000-0000-4000-8000-000000000002',
  '{"completed_at": "2027-01-05T09:00:00Z", "completed_estimate_minutes": 0, "completed_estimate_source": "guess"}');
select is(pg_temp.snapshot('a1000000-0000-4000-8000-000000000002'), 'null null', 'zero minutes and an unknown source store null');
select pg_temp.change('a1000000-0000-4000-8000-000000000002',
  '{"completed_estimate_minutes": 29.6, "completed_estimate_source": "default"}', '2027-01-05T09:01:00Z');
select is(pg_temp.snapshot('a1000000-0000-4000-8000-000000000002'), '30 default', 'minutes are rounded to whole ones');
select pg_temp.change('a1000000-0000-4000-8000-000000000002',
  '{"completed_estimate_minutes": "30", "completed_estimate_source": 3}', '2027-01-05T09:02:00Z');
select is(pg_temp.snapshot('a1000000-0000-4000-8000-000000000002'), 'null null', 'values of the wrong type store null');

-- The AI may not set either field, on an existing task or a new one.
select throws_ok(
  $$ select pg_temp.change('a1000000-0000-4000-8000-000000000001', '{"completed_estimate_minutes": 60}', '2027-01-05T10:00:00Z', 'ai') $$,
  '22023', 'the AI may not set the completion estimate', 'the AI may not set the minutes'
);
select throws_ok(
  $$ select pg_temp.change('a1000000-0000-4000-8000-000000000001', '{"completed_estimate_source": "learned"}', '2027-01-05T10:00:00Z', 'ai') $$,
  '22023', 'the AI may not set the completion estimate', 'nor the source'
);
select is(pg_temp.snapshot('a1000000-0000-4000-8000-000000000001'), '45 owner', 'the snapshot is unchanged');

-- Another owner sees none of it and cannot change it.
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);
select is((select count(*)::int from public.tasks where completed_estimate_minutes is not null), 0, 'another owner sees no snapshot');
update public.tasks set completed_estimate_minutes = 99 where id = 'a1000000-0000-4000-8000-000000000001';
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
select is(pg_temp.snapshot('a1000000-0000-4000-8000-000000000001'), '45 owner', 'nor change it');

select * from finish();
rollback;
