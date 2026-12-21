-- S-20: shared ready-by dates. Owner-only (RLS and column grants), written through apply_changes
-- by the owner, never the AI; after the insert only withdrawn_at changes.
begin;
create extension if not exists pgtap with schema extensions;
select plan(20);

insert into auth.users (id, aud, role, email)
values
  ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'test-owner@example.com'),
  ('22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'test-other@example.com');

insert into public.tasks (id, owner_id, title, raw_input, captured_at)
values
  ('a1000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'Contract', 'Contract', now()),
  ('a2000000-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'Other task', 'Other task', now());

-- One change to a share, as the device sends it.
create function pg_temp.share(row_id text, fields jsonb, edited_at text default '2026-12-21T09:00:00Z', source text default 'owner')
returns jsonb language sql as $$
  select public.apply_changes(jsonb_build_array(jsonb_build_object(
    'id', gen_random_uuid(), 'entity', 'ready_by_share', 'row_id', row_id, 'edited_at', edited_at, 'source', source, 'fields', fields)))
$$;

select ok((select relrowsecurity from pg_class where oid = 'public.ready_by_shares'::regclass), 'ready_by_shares has RLS');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

select is(
  pg_temp.share('b1000000-0000-4000-8000-000000000001',
    '{"task_id": "a1000000-0000-4000-8000-000000000001", "early_on": "2026-12-29", "late_on": "2026-12-31", "confidence": "medium", "shared_at": "2026-12-21T09:00:00Z"}')
    #>> '{ready_by_share,0,late_on}',
  '2026-12-31',
  'sharing returns the stored share'
);
select results_eq(
  $$ select owner_id, early_on, withdrawn_at from public.ready_by_shares $$,
  $$ values ('11111111-1111-4111-8111-111111111111'::uuid, '2026-12-29'::date, null::timestamptz) $$,
  'it belongs to the owner and is not withdrawn'
);
select is(
  pg_temp.share('b1000000-0000-4000-8000-000000000002',
    '{"task_id": "a1000000-0000-4000-8000-000000000001", "early_on": "2027-01-05", "late_on": "2027-01-04", "confidence": "low", "shared_at": "2026-12-21T09:00:00Z"}')
    #>> '{ready_by_share,0,early_on}',
  '2027-01-04',
  'an early date after the late one becomes the late one'
);

-- What a new share needs.
select throws_ok(
  $$ select pg_temp.share('b1000000-0000-4000-8000-000000000003', '{"task_id": "a1000000-0000-4000-8000-000000000001", "early_on": "2026-12-29", "confidence": "low", "shared_at": "2026-12-21T09:00:00Z"}') $$,
  '22023', null, 'a share without a late date is refused'
);
select throws_ok(
  $$ select pg_temp.share('b1000000-0000-4000-8000-000000000003', '{"task_id": "a1000000-0000-4000-8000-000000000001", "early_on": "2026-12-29", "late_on": "2026-12-31", "confidence": "sure", "shared_at": "2026-12-21T09:00:00Z"}') $$,
  '22023', null, 'an unknown confidence is refused'
);
select throws_ok(
  $$ select pg_temp.share('b1000000-0000-4000-8000-000000000003', '{"task_id": "a1000000-0000-4000-8000-000000000001", "early_on": "2026-12-29", "late_on": "2026-12-31", "confidence": "low"}') $$,
  '22023', null, 'a share without its time is refused'
);
select throws_ok(
  $$ select pg_temp.share('b1000000-0000-4000-8000-000000000003', '{"task_id": "a2000000-0000-4000-8000-000000000001", "early_on": "2026-12-29", "late_on": "2026-12-31", "confidence": "low", "shared_at": "2026-12-21T09:00:00Z"}') $$,
  '22023', 'a date can only be shared for your own task', 'another owner''s task is refused as bad data'
);
select throws_ok(
  $$ select pg_temp.share('b1000000-0000-4000-8000-000000000003', '{"task_id": "a1000000-0000-4000-8000-000000000001", "early_on": "2026-12-29", "late_on": "2026-12-31", "confidence": "low", "shared_at": "2026-12-21T09:00:00Z"}', '2026-12-21T09:00:00Z', 'ai') $$,
  '42501', 'only the owner shares dates', 'the AI cannot share a date'
);

-- What was shared never changes; withdrawing does, the later edit winning.
select lives_ok(
  $$ select pg_temp.share('b1000000-0000-4000-8000-000000000001', '{"late_on": "2027-02-01", "task_id": "a2000000-0000-4000-8000-000000000001", "confidence": "high"}', '2026-12-21T10:00:00Z') $$,
  'a later change to the shared dates is accepted'
);
select results_eq(
  $$ select task_id, late_on, confidence from public.ready_by_shares where id = 'b1000000-0000-4000-8000-000000000001' $$,
  $$ values ('a1000000-0000-4000-8000-000000000001'::uuid, '2026-12-31'::date, 'medium') $$,
  'but changes nothing'
);
select isnt(
  pg_temp.share('b1000000-0000-4000-8000-000000000001', '{"withdrawn_at": "2026-12-21T11:00:00Z"}', '2026-12-21T11:00:00Z') #>> '{ready_by_share,0,withdrawn_at}',
  null, 'a share can be withdrawn'
);
select isnt(
  pg_temp.share('b1000000-0000-4000-8000-000000000001', '{"withdrawn_at": null}', '2026-12-21T10:30:00Z') #>> '{ready_by_share,0,withdrawn_at}',
  null, 'an earlier edit does not bring it back'
);
select is(
  pg_temp.share('b1000000-0000-4000-8000-000000000001', '{"withdrawn_at": null}', '2026-12-21T12:00:00Z') #>> '{ready_by_share,0,withdrawn_at}',
  null, 'a later one does'
);

-- Direct writes outside apply_changes.
select throws_ok(
  $$ update public.ready_by_shares set late_on = '2027-02-01' $$,
  '42501', null, 'a direct update cannot change the dates'
);
select throws_ok(
  $$ delete from public.ready_by_shares $$,
  '42501', null, 'shares cannot be deleted directly'
);

-- Another owner sees none of them; nobody signed in sees nothing.
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);
select is((select count(*)::int from public.ready_by_shares), 0, 'another owner sees no shares');
set local role anon;
select throws_ok($$ select * from public.ready_by_shares $$, '42501', null, 'signed out, the table is closed');

-- Deleting a task for good removes its shares.
reset role;
select is((select count(*)::int from public.ready_by_shares where owner_id = '11111111-1111-4111-8111-111111111111'), 2, 'two shares are stored');
delete from public.tasks where id = 'a1000000-0000-4000-8000-000000000001';
select is(
  (select count(*)::int from public.ready_by_shares where task_id = 'a1000000-0000-4000-8000-000000000001'),
  0, 'deleting a task removes its shares'
);

select * from finish();
rollback;
