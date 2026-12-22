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

-- Local only: where pg_cron's ai-sort-sweep posts (the edge runtime, seen from the database
-- container) and the cron secret it sends. Production values are set by the owner in Vault.
-- The same secret goes in supabase/functions/.env as KAIROS_CRON_SECRET (see .env.example).
select vault.create_secret('http://host.docker.internal:55321/functions/v1/ai-sort', 'kairos_ai_sort_url');
select vault.create_secret('kairos-local-cron-secret', 'kairos_cron_secret');
-- Local only: where the reminders job posts claimed reminders (S-10).
select vault.create_secret('http://host.docker.internal:55321/functions/v1/send-reminders', 'kairos_send_reminders_url');
-- Local only: where the meeting-notes sweep posts (S-12).
select vault.create_secret('http://host.docker.internal:55321/functions/v1/meeting-notes', 'kairos_meeting_notes_url');
-- Local only: where the weekly-summary job posts weeks waiting for their AI text (S-27).
select vault.create_secret('http://host.docker.internal:55321/functions/v1/weekly-summary', 'kairos_weekly_summary_url');
-- Local only: where the research sweep posts runs the app didn't finish (S-28).
select vault.create_secret('http://host.docker.internal:55321/functions/v1/task-research', 'kairos_task_research_url');
