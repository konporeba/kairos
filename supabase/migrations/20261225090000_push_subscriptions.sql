-- S-10 phase 1: one row per device that turned on reminders (a Web Push subscription), so
-- the send-reminders function can reach every device and drop the ones that are gone.
--
-- Not a synced entity: a subscription belongs to one device and is saved online when the
-- owner taps "Turn on reminders" (and re-saved each time the app opens). The device writes
-- only through public.save_push_subscription; it may read and remove its own rows.
-- Additive only: a new, empty table.

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  endpoint text not null unique check (endpoint like 'https://%' and length(endpoint) <= 1024),
  p256dh text not null check (length(p256dh) between 40 and 200),
  auth text not null check (length(auth) between 10 and 100),
  label text not null default 'Device' check (length(label) <= 80),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  last_success_at timestamptz,
  last_failure_at timestamptz,
  failure_count integer not null default 0
);
comment on table public.push_subscriptions is 'Devices that turned on reminders (S-10): the Web Push subscription of each, for send-reminders.';
comment on column public.push_subscriptions.endpoint is 'The push service URL of the subscription; unique per browser install.';
comment on column public.push_subscriptions.last_seen_at is 'When the device last re-saved the subscription (each app open).';

create index push_subscriptions_owner_idx on public.push_subscriptions (owner_id);

alter table public.push_subscriptions enable row level security;

create policy "owner can read own push subscriptions" on public.push_subscriptions for select to authenticated
  using (owner_id = (select auth.uid()));
create policy "owner can remove own push subscriptions" on public.push_subscriptions for delete to authenticated
  using (owner_id = (select auth.uid()));

-- No insert/update policies, and no insert/update grants: saving goes through
-- save_push_subscription, and only the send-reminders function (server key) records
-- successes and failures.
revoke insert, update on public.push_subscriptions from anon, authenticated;

-- Saves this device's subscription for the signed-in owner, or refreshes it (new keys after
-- the browser rotated them, label, last_seen_at). An endpoint saved by another owner is
-- refused rather than taken over. Returns the row id.
create function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_label text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := auth.uid();
  v_id uuid;
begin
  if v_owner is null then
    raise exception 'sign in to turn on reminders' using errcode = '42501';
  end if;
  if exists (select 1 from public.push_subscriptions where endpoint = p_endpoint and owner_id <> v_owner) then
    raise exception 'this push endpoint belongs to another owner' using errcode = '42501';
  end if;
  insert into public.push_subscriptions as s (owner_id, endpoint, p256dh, auth, label)
  values (v_owner, p_endpoint, p_p256dh, p_auth, coalesce(nullif(left(btrim(p_label), 80), ''), 'Device'))
  on conflict (endpoint) do update
    set p256dh = excluded.p256dh,
        auth = excluded.auth,
        label = excluded.label,
        last_seen_at = now(),
        failure_count = case when s.p256dh = excluded.p256dh and s.auth = excluded.auth then s.failure_count else 0 end
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function public.save_push_subscription(text, text, text, text) from public, anon;
grant execute on function public.save_push_subscription(text, text, text, text) to authenticated;

-- send-reminders records each delivery attempt: a success clears the failure count, a
-- failure (other than "gone", which deletes the row) counts up. Server key only.
create function public.push_subscription_result(p_id uuid, p_ok boolean)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.push_subscriptions
     set last_success_at = case when p_ok then now() else last_success_at end,
         last_failure_at = case when p_ok then last_failure_at else now() end,
         failure_count = case when p_ok then 0 else failure_count + 1 end
   where id = p_id;
$$;

revoke all on function public.push_subscription_result(uuid, boolean) from public, anon, authenticated;
grant execute on function public.push_subscription_result(uuid, boolean) to service_role;
