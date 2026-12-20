-- S-10 phase 1: devices that turned on reminders. Saved only through save_push_subscription,
-- each owner sees and removes only their own, and nobody can take over another's endpoint.
begin;
create extension if not exists pgtap with schema extensions;
select plan(12);

insert into auth.users (id, aud, role, email)
values
  ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'test-owner@example.com'),
  ('22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'test-other@example.com');

select ok((select relrowsecurity from pg_class where oid = 'public.push_subscriptions'::regclass), 'push_subscriptions has RLS');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

select isnt(
  public.save_push_subscription('https://web.push.apple.com/AAA', repeat('p', 87), repeat('a', 22), 'iPhone'),
  null,
  'the owner saves a subscription'
);

select throws_ok(
  $$ insert into public.push_subscriptions (endpoint, p256dh, auth) values ('https://fcm.googleapis.com/x', repeat('p', 87), repeat('a', 22)) $$,
  '42501',
  null,
  'the device cannot insert directly'
);

-- Saving again refreshes the same row (new keys, label) instead of adding one.
select public.save_push_subscription('https://web.push.apple.com/AAA', repeat('q', 87), repeat('b', 22), '  ');
select results_eq(
  $$ select count(*)::int, min(label), min(p256dh) = repeat('q', 87) from public.push_subscriptions $$,
  $$ values (1, 'Device', true) $$,
  'saving again updates the row; a blank label becomes Device'
);

select throws_ok(
  $$ select public.save_push_subscription('http://insecure.example/x', repeat('p', 87), repeat('a', 22), 'x') $$,
  '23514',
  null,
  'an endpoint that is not https is refused'
);

-- Another owner sees nothing and cannot take the endpoint over.
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);
select is((select count(*)::int from public.push_subscriptions), 0, 'another owner sees no subscriptions');
select throws_ok(
  $$ select public.save_push_subscription('https://web.push.apple.com/AAA', repeat('p', 87), repeat('a', 22), 'Mine') $$,
  '42501',
  null,
  'another owner cannot take over the endpoint'
);
delete from public.push_subscriptions;

select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
select is((select count(*)::int from public.push_subscriptions), 1, 'another owner''s delete removed nothing');

select throws_ok(
  $$ update public.push_subscriptions set failure_count = 0 $$,
  '42501',
  null,
  'the device cannot update rows directly'
);

select throws_ok(
  $$ select public.push_subscription_result((select id from public.push_subscriptions limit 1), true) $$,
  '42501',
  null,
  'the device cannot record delivery results'
);

delete from public.push_subscriptions;
select is((select count(*)::int from public.push_subscriptions), 0, 'the owner removes their device');

-- Signed out: refused.
reset role;
set local role anon;
select throws_ok(
  $$ select public.save_push_subscription('https://web.push.apple.com/BBB', repeat('p', 87), repeat('a', 22), 'x') $$,
  '42501',
  null,
  'signed out cannot save'
);

select * from finish();
rollback;
