-- S-12 review fixes for the Wispr connection.
-- F3: when Wispr refuses the registered client itself (invalid_client or unauthorized_client),
--     forget the client too, so the next Connect registers afresh instead of reusing a dead
--     client_id. invalid_grant (the sign-in only) keeps the client, as before.
-- F5: two runs refreshing at once must not leave the connection "expired" with good tokens:
--     a refused refresh expires it only while the refused token is still the stored one, and a
--     successful refresh marks an expired connection connected again.

drop function public.wispr_mark_expired(uuid, text);

-- p_refused: the refresh token Wispr refused; null when the expiry does not come from a refresh.
create function public.wispr_mark_expired(p_owner uuid, p_error text, p_refused text default null)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.wispr_connections set status = 'expired', last_error = left(p_error, 500)
  where owner_id = p_owner
    and (p_refused is null or not exists (
      select 1 from integrations.wispr_tokens t
      where t.owner_id = p_owner and t.refresh_token is distinct from p_refused
    ));
  delete from integrations.wispr_clients
  where owner_id = p_owner and p_error in ('invalid_client', 'unauthorized_client');
$$;

-- As before; a refresh (p_connect false) now also marks an expired connection connected again:
-- a refresh that worked proves the sign-in does.
create or replace function public.wispr_save_tokens(p_owner uuid, p_access text, p_refresh text, p_expires_at timestamptz, p_connect boolean)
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
  else
    update public.wispr_connections set status = 'connected', last_error = null
    where owner_id = p_owner and status = 'expired';
  end if;
end;
$$;

revoke execute on function public.wispr_mark_expired(uuid, text, text) from public, anon, authenticated;
grant execute on function public.wispr_mark_expired(uuid, text, text) to service_role;
