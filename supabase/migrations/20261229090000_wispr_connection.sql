-- S-12 phase 1: the owner's Wispr Flow connection (meeting notes, FR-004).
--
-- OAuth secrets (the registered client, tokens, and in-flight sign-in states) live in schema
-- `integrations`, which the API roles cannot see; edge functions reach them only through the
-- service-role functions below. The device sees one status row per owner in
-- public.wispr_connections (read-only to the owner).

create schema integrations;
revoke all on schema integrations from public, anon, authenticated;

-- The client Kairos registered with Wispr's authorization server (Dynamic Client Registration),
-- with the endpoints discovered at registration so refreshes need no rediscovery.
create table integrations.wispr_clients (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  client_id text not null,
  client_secret text,
  token_auth_method text not null default 'none',
  redirect_uri text not null,
  authorization_endpoint text not null,
  token_endpoint text not null,
  resource text not null,
  scope text,
  created_at timestamptz not null default now()
);

create table integrations.wispr_tokens (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  access_token text not null,
  refresh_token text,
  expires_at timestamptz,
  updated_at timestamptz not null default now()
);

-- One row per sign-in started and not yet finished: single use, 10 minutes.
create table integrations.oauth_states (
  state text primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  code_verifier text not null,
  return_origin text not null,
  expires_at timestamptz not null default now() + interval '10 minutes'
);

-- --- What the owner sees ------------------------------------------------------------------

create table public.wispr_connections (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  status text not null check (status in ('connected', 'expired')),
  -- First connect; meetings that ended before it are never read (S-12: no backfill). A
  -- reconnect after expiry keeps it, so meetings from the gap are still read.
  connected_at timestamptz not null default now(),
  -- Last successful check of Wispr, and the meeting time it covered (set by the sweep, phase 2).
  checked_at timestamptz,
  checked_through timestamptz,
  last_error text,
  updated_at timestamptz not null default now()
);

comment on table public.wispr_connections is 'Wispr Flow connection status per owner (S-12). Server-written; the owner reads it.';

create trigger wispr_connections_set_updated_at before update on public.wispr_connections
  for each row execute function public.set_updated_at();

alter table public.wispr_connections enable row level security;

create policy "owner can read own wispr connection" on public.wispr_connections for select to authenticated
  using (owner_id = (select auth.uid()));

revoke all on public.wispr_connections from anon, authenticated;
grant select on public.wispr_connections to authenticated;

-- --- Service-role access ------------------------------------------------------------------

-- Everything the functions need about one owner's connection, as one JSON object:
-- { client: {…} | null, tokens: {…} | null, connection: {…} | null }.
create function public.wispr_get(p_owner uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'client', (select to_jsonb(c) - 'owner_id' from integrations.wispr_clients c where c.owner_id = p_owner),
    'tokens', (select to_jsonb(t) - 'owner_id' from integrations.wispr_tokens t where t.owner_id = p_owner),
    'connection', (select to_jsonb(w) - 'owner_id' from public.wispr_connections w where w.owner_id = p_owner)
  );
$$;

create function public.wispr_save_client(p_owner uuid, p_client jsonb)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into integrations.wispr_clients as c
    (owner_id, client_id, client_secret, token_auth_method, redirect_uri, authorization_endpoint, token_endpoint, resource, scope)
  values (
    p_owner,
    p_client ->> 'client_id',
    p_client ->> 'client_secret',
    coalesce(p_client ->> 'token_auth_method', 'none'),
    p_client ->> 'redirect_uri',
    p_client ->> 'authorization_endpoint',
    p_client ->> 'token_endpoint',
    p_client ->> 'resource',
    p_client ->> 'scope'
  )
  on conflict (owner_id) do update set
    client_id = excluded.client_id,
    client_secret = excluded.client_secret,
    token_auth_method = excluded.token_auth_method,
    redirect_uri = excluded.redirect_uri,
    authorization_endpoint = excluded.authorization_endpoint,
    token_endpoint = excluded.token_endpoint,
    resource = excluded.resource,
    scope = excluded.scope,
    created_at = now();
$$;

-- Records a sign-in in flight (and drops expired ones).
create function public.wispr_put_state(p_state text, p_owner uuid, p_verifier text, p_return_origin text)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from integrations.oauth_states where expires_at < now();
  insert into integrations.oauth_states (state, owner_id, code_verifier, return_origin)
  values (p_state, p_owner, p_verifier, p_return_origin);
$$;

-- Consumes a sign-in state: { owner_id, code_verifier, return_origin }, or null when it is
-- unknown, used or expired. A state works once.
create function public.wispr_take_state(p_state text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v integrations.oauth_states;
begin
  delete from integrations.oauth_states s where s.state = p_state returning * into v;
  if v.state is null or v.expires_at < now() then
    return null;
  end if;
  return jsonb_build_object('owner_id', v.owner_id, 'code_verifier', v.code_verifier, 'return_origin', v.return_origin);
end;
$$;

-- Stores tokens. p_connect (a finished sign-in) also marks the connection connected, keeping
-- the first connected_at; a refresh (p_connect false) only replaces the tokens.
create function public.wispr_save_tokens(p_owner uuid, p_access text, p_refresh text, p_expires_at timestamptz, p_connect boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into integrations.wispr_tokens as t (owner_id, access_token, refresh_token, expires_at)
  values (p_owner, p_access, p_refresh, p_expires_at)
  on conflict (owner_id) do update set
    access_token = excluded.access_token,
    refresh_token = excluded.refresh_token,
    expires_at = excluded.expires_at,
    updated_at = now();

  if p_connect then
    insert into public.wispr_connections as w (owner_id, status)
    values (p_owner, 'connected')
    on conflict (owner_id) do update set status = 'connected', last_error = null;
  end if;
end;
$$;

-- The sign-in no longer works (refresh refused): the owner must reconnect.
create function public.wispr_mark_expired(p_owner uuid, p_error text)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.wispr_connections set status = 'expired', last_error = left(p_error, 500)
  where owner_id = p_owner;
$$;

-- Disconnect: forget the tokens and the status (the registered client stays for a reconnect).
-- A later Connect starts afresh, so meetings from before it are not read.
create function public.wispr_disconnect(p_owner uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from integrations.wispr_tokens where owner_id = p_owner;
  delete from integrations.oauth_states where owner_id = p_owner;
  delete from public.wispr_connections where owner_id = p_owner;
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.wispr_get(uuid)',
    'public.wispr_save_client(uuid, jsonb)',
    'public.wispr_put_state(text, uuid, text, text)',
    'public.wispr_take_state(text)',
    'public.wispr_save_tokens(uuid, text, text, timestamptz, boolean)',
    'public.wispr_mark_expired(uuid, text)',
    'public.wispr_disconnect(uuid)'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end;
$$;
