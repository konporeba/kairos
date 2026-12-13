# Owner sign-in — operator setup

Steps a human runs once. No secrets belong in this file or in git.

## Local stack (development)

1. Start Docker, then `npm run db:start`. Kairos uses ports 553xx (API `http://127.0.0.1:55321`, Studio `http://127.0.0.1:55323`) so it can run beside other local Supabase projects.
2. `npm run db:reset` applies migrations and seeds the local owner (`owner@kairos.local` / `kairos-local-owner`, see `supabase/seed.sql`).
3. Copy `.env.example` to `.env.local` and paste the publishable key printed by `npx supabase status` into `EXPO_PUBLIC_SUPABASE_ANON_KEY`.
4. `npm run web`. `.env.local` overrides `.env`, so local development always talks to the local stack.

## Hosted project (once)

1. In the Supabase dashboard, create a project named `kairos` in **Central EU (Frankfurt)**. Store the database password in your password manager.
2. In a terminal: `npx supabase login`, then `npx supabase link --project-ref <ref>`.
3. Push the schema: `npx supabase db push`. Check in the dashboard that `owner_settings` exists with RLS enabled and three policies.
4. **Authentication → Sign In / Providers**: turn **Allow new users to sign up** off. Keep the Email provider on. Leave session time-box and inactivity timeout unset.
5. **Authentication → Users → Add user → Create new user**: the owner's email and a strong password, with **Auto Confirm User** ticked. Then, in the SQL editor:
   ```sql
   insert into public.owner_settings (owner_id)
   select id from auth.users where email = '<owner email>';
   ```
6. Create `.env` in the repo root with the public values from **Project Settings → API Keys**:
   ```
   EXPO_PUBLIC_SUPABASE_URL=https://<ref>.supabase.co
   EXPO_PUBLIC_SUPABASE_ANON_KEY=<publishable key, sb_publishable_…>
   ```
   Commit `.env`: it holds only `EXPO_PUBLIC_` values, which are public by design, and CI's `npm run build:web` needs them. Never put the secret key, service-role key or database password in it.
7. Check: build with `npm run build:web`, open it (or the preview URL) and sign in as the owner. A sign-up request should return `signup_disabled`:
   ```sh
   curl -s -X POST "https://<ref>.supabase.co/auth/v1/signup" -H "apikey: <publishable key>" \
     -H "Content-Type: application/json" -d '{"email":"x@example.com","password":"Passw0rd!x"}'
   ```

Until `.env` is committed, deployed builds stop at startup with a "EXPO_PUBLIC_SUPABASE_URL … must be set" error.
