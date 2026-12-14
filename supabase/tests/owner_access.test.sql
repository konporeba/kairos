-- Owner-only access to owner_settings: the owner reads/updates their row;
-- another authenticated user and anon see nothing and cannot write for the owner.
begin;
create extension if not exists pgtap with schema extensions;
select plan(10);

-- Fixtures: an owner and a second user (local seed may or may not be loaded).
insert into auth.users (id, aud, role, email)
values
  ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'test-owner@example.com'),
  ('22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'test-other@example.com');
insert into public.owner_settings (owner_id)
values ('11111111-1111-4111-8111-111111111111');

-- (a) owner
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

select results_eq(
  $$ select owner_id::text, time_zone from public.owner_settings $$,
  $$ values ('11111111-1111-4111-8111-111111111111', 'Europe/Warsaw') $$,
  'owner sees exactly their own settings row'
);

select lives_ok(
  $$ update public.owner_settings set time_zone = 'Europe/London'
     where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  'owner can update their own row'
);

select is(
  (select time_zone from public.owner_settings where owner_id = '11111111-1111-4111-8111-111111111111'),
  'Europe/London',
  'owner update took effect'
);

-- (b) another authenticated user
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);

select is_empty(
  $$ select 1 from public.owner_settings $$,
  'another user sees no rows'
);

select throws_ok(
  $$ insert into public.owner_settings (owner_id) values ('11111111-1111-4111-8111-111111111111') $$,
  '42501',
  null,
  'another user cannot insert a row for the owner'
);

update public.owner_settings set time_zone = 'UTC'
where owner_id = '11111111-1111-4111-8111-111111111111';

select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
select is(
  (select time_zone from public.owner_settings where owner_id = '11111111-1111-4111-8111-111111111111'),
  'Europe/London',
  'another user''s update does not touch the owner''s row'
);

select lives_ok(
  $$ delete from public.owner_settings where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  'delete statement runs'
);
select isnt_empty(
  $$ select 1 from public.owner_settings where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  'owner cannot delete their settings row (no delete policy)'
);

-- (c) anon
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);

select is_empty(
  $$ select 1 from public.owner_settings $$,
  'anon sees no rows'
);

select throws_ok(
  $$ insert into public.owner_settings (owner_id) values ('11111111-1111-4111-8111-111111111111') $$,
  '42501',
  null,
  'anon cannot insert a settings row'
);

select * from finish();
rollback;
