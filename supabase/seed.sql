-- Local-only seed: the single Kairos owner. Never run against the hosted project
-- (there the owner is created once from the dashboard). Credentials match .env.example.

-- Guard: refuse to run anywhere that already has users. After a local `db reset`,
-- auth.users is always empty; the hosted project always holds the owner.
do $$
begin
  if exists (select 1 from auth.users) then
    raise exception 'supabase/seed.sql is local-only: auth.users already has rows, refusing to seed';
  end if;
end
$$;

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password,
  email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data,
  confirmation_token, recovery_token, email_change, email_change_token_new
) values (
  '00000000-0000-0000-0000-000000000000',
  'a0000000-0000-4000-8000-000000000001',
  'authenticated', 'authenticated',
  'owner@kairos.local',
  extensions.crypt('kairos-local-owner', extensions.gen_salt('bf')),
  now(), now(), now(),
  '{"provider":"email","providers":["email"]}', '{}',
  '', '', '', ''
);

insert into auth.identities (
  id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at
) values (
  'a0000000-0000-4000-8000-000000000001',
  'a0000000-0000-4000-8000-000000000001',
  'a0000000-0000-4000-8000-000000000001',
  'email',
  '{"sub":"a0000000-0000-4000-8000-000000000001","email":"owner@kairos.local","email_verified":true}',
  now(), now(), now()
);

insert into public.owner_settings (owner_id)
values ('a0000000-0000-4000-8000-000000000001');
