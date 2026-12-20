-- S-12 phase 1: Wispr Flow connection. OAuth secrets are out of the API roles' reach; the
-- owner reads only their own status row; the service-role functions keep connected_at on a
-- reconnect, consume a sign-in state once, and refuse expired states.
begin;
create extension if not exists pgtap with schema extensions;
select plan(19);

insert into auth.users (id, aud, role, email)
values
  ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'test-owner@example.com'),
  ('22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'test-other@example.com');

-- --- Service role: the connection lifecycle ---------------------------------------------
set local role service_role;

select lives_ok(
  $$ select public.wispr_save_client('11111111-1111-4111-8111-111111111111', jsonb_build_object(
       'client_id', 'client-1', 'redirect_uri', 'https://x.test/functions/v1/wispr-auth',
       'authorization_endpoint', 'https://auth.test/authorize', 'token_endpoint', 'https://auth.test/token',
       'resource', 'https://api.test/connect/mcp')) $$,
  'service role registers a client'
);

select public.wispr_put_state('state-1', '11111111-1111-4111-8111-111111111111', 'verifier-1', 'https://app.test');

select is(
  public.wispr_take_state('state-1') ->> 'code_verifier',
  'verifier-1',
  'a sign-in state is returned once'
);
select is(public.wispr_take_state('state-1'), null, 'a used state is gone');

select public.wispr_put_state('state-old', '11111111-1111-4111-8111-111111111111', 'verifier-2', 'https://app.test');
reset role;
update integrations.oauth_states set expires_at = now() - interval '1 second' where state = 'state-old';
set local role service_role;
select is(public.wispr_take_state('state-old'), null, 'an expired state is refused');

select public.wispr_save_tokens('11111111-1111-4111-8111-111111111111', 'access-1', 'refresh-1', now() + interval '1 hour', true);
reset role;
update public.wispr_connections set connected_at = '2026-12-01T10:00:00Z' where owner_id = '11111111-1111-4111-8111-111111111111';
set local role service_role;

select is(
  public.wispr_get('11111111-1111-4111-8111-111111111111') #>> '{connection,status}',
  'connected',
  'a finished sign-in marks the connection connected'
);
select is(
  public.wispr_get('11111111-1111-4111-8111-111111111111') #>> '{tokens,refresh_token}',
  'refresh-1',
  'tokens are stored'
);

select public.wispr_save_tokens('11111111-1111-4111-8111-111111111111', 'access-2', 'refresh-2', now() + interval '1 hour', false);
select is(
  public.wispr_get('11111111-1111-4111-8111-111111111111') #>> '{tokens,refresh_token}',
  'refresh-2',
  'a refresh replaces the tokens'
);

select public.wispr_mark_expired('11111111-1111-4111-8111-111111111111', 'invalid_grant');
select is(
  public.wispr_get('11111111-1111-4111-8111-111111111111') #>> '{connection,status}',
  'expired',
  'a refused refresh marks the connection expired'
);

select public.wispr_save_tokens('11111111-1111-4111-8111-111111111111', 'access-3', 'refresh-3', null, true);
select is(
  (public.wispr_get('11111111-1111-4111-8111-111111111111') #>> '{connection,connected_at}')::timestamptz,
  '2026-12-01T10:00:00Z'::timestamptz,
  'a reconnect after expiry keeps the first connected_at'
);
select is(
  public.wispr_get('11111111-1111-4111-8111-111111111111') #>> '{connection,last_error}',
  null,
  'a reconnect clears the last error'
);

-- --- Owner: reads own status, nothing else ------------------------------------------------
reset role;
insert into public.wispr_connections (owner_id, status) values ('22222222-2222-4222-8222-222222222222', 'connected');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

select results_eq(
  $$ select owner_id::text, status from public.wispr_connections $$,
  $$ values ('11111111-1111-4111-8111-111111111111', 'connected') $$,
  'owner sees exactly their own connection'
);
select throws_ok(
  $$ update public.wispr_connections set status = 'expired' $$,
  '42501', null, 'owner cannot change the status'
);
select throws_ok(
  $$ insert into public.wispr_connections (owner_id, status) values ('11111111-1111-4111-8111-111111111111', 'connected') $$,
  '42501', null, 'owner cannot insert a status'
);
select throws_ok(
  $$ select * from integrations.wispr_tokens $$,
  '42501', null, 'owner cannot read tokens'
);
select throws_ok(
  $$ select * from integrations.wispr_clients $$,
  '42501', null, 'owner cannot read the registered client'
);
select throws_ok(
  $$ select public.wispr_get('11111111-1111-4111-8111-111111111111') $$,
  '42501', null, 'owner cannot call the service-role functions'
);

set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$ select 1 from public.wispr_connections $$, '42501', null, 'anon cannot read connections');

-- --- Disconnect ---------------------------------------------------------------------------
set local role service_role;
select public.wispr_disconnect('11111111-1111-4111-8111-111111111111');
select is(
  public.wispr_get('11111111-1111-4111-8111-111111111111') - 'client',
  '{"tokens": null, "connection": null}'::jsonb,
  'disconnect forgets tokens and status'
);
select isnt(
  public.wispr_get('11111111-1111-4111-8111-111111111111') -> 'client',
  'null'::jsonb,
  'disconnect keeps the registered client for a reconnect'
);

select * from finish();
rollback;
