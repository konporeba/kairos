-- S-12 review fixes: a refused client is forgotten so Connect registers again; a refused
-- sign-in keeps the client (F3). Two runs refreshing at once never leave good tokens marked
-- expired, whichever saves first (F5).
begin;
create extension if not exists pgtap with schema extensions;
select plan(8);

insert into auth.users (id, aud, role, email)
values ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'test-owner@example.com');

set local role service_role;

select public.wispr_save_client('11111111-1111-4111-8111-111111111111', jsonb_build_object(
  'client_id', 'client-1', 'redirect_uri', 'https://x.test/functions/v1/wispr-auth',
  'authorization_endpoint', 'https://auth.test/authorize', 'token_endpoint', 'https://auth.test/token',
  'resource', 'https://api.test/connect/mcp'));
select public.wispr_save_tokens('11111111-1111-4111-8111-111111111111', 'access-1', 'refresh-1', null, true);

select public.wispr_mark_expired('11111111-1111-4111-8111-111111111111', 'invalid_grant');
select is(
  public.wispr_get('11111111-1111-4111-8111-111111111111') #>> '{client,client_id}',
  'client-1',
  'a refused sign-in keeps the registered client'
);

select public.wispr_mark_expired('11111111-1111-4111-8111-111111111111', 'invalid_client');
select is(
  public.wispr_get('11111111-1111-4111-8111-111111111111') -> 'client',
  'null'::jsonb,
  'a refused client is forgotten, so Connect registers again'
);
select is(
  public.wispr_get('11111111-1111-4111-8111-111111111111') #>> '{connection,status}',
  'expired',
  'the connection is still marked expired'
);

-- F5, the winner saves first: the loser's refusal of the old token expires nothing.
select public.wispr_save_tokens('11111111-1111-4111-8111-111111111111', 'access-2', 'refresh-2', null, true);
select public.wispr_save_tokens('11111111-1111-4111-8111-111111111111', 'access-3', 'refresh-3', null, false);
select public.wispr_mark_expired('11111111-1111-4111-8111-111111111111', 'invalid_grant', 'refresh-2');
select is(
  public.wispr_get('11111111-1111-4111-8111-111111111111') #>> '{connection,status}',
  'connected',
  'a refusal of a token already replaced leaves the connection connected'
);

-- F5, the loser expires first: the winner's save marks it connected again.
select public.wispr_mark_expired('11111111-1111-4111-8111-111111111111', 'invalid_grant', 'refresh-3');
select is(
  public.wispr_get('11111111-1111-4111-8111-111111111111') #>> '{connection,status}',
  'expired',
  'a refusal of the stored token expires the connection'
);
select public.wispr_save_tokens('11111111-1111-4111-8111-111111111111', 'access-4', 'refresh-4', null, false);
select is(
  (public.wispr_get('11111111-1111-4111-8111-111111111111') -> 'connection') ->> 'status',
  'connected',
  'a refresh that worked marks the connection connected again'
);
select is(
  public.wispr_get('11111111-1111-4111-8111-111111111111') #>> '{connection,last_error}',
  null,
  'and clears the error'
);

reset role;
set local role authenticated;
select throws_ok(
  $$ select public.wispr_mark_expired('11111111-1111-4111-8111-111111111111', 'invalid_client') $$,
  '42501',
  null,
  'the app cannot call it'
);

select * from finish();
rollback;
