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
7. Check: build with `npm run build:web`, open it (or the preview URL) and sign in as the owner. Confirm sign-ups are off by reading the public auth settings (read-only; expect `"disable_signup":true`):
   ```sh
   curl -s "https://<ref>.supabase.co/auth/v1/settings" -H "apikey: <publishable key>"
   ```
   Do not probe the hosted sign-up endpoint: if sign-ups are still on, it creates a real account and sends it an email. The hosted dashboard toggle only applies after **Save changes**.

Without `.env`, builds stop at startup with an "EXPO_PUBLIC_SUPABASE_URL … must be set" error.

## Testing on iPhone before merging

The iPhone can't reach the local stack, and Face ID needs HTTPS. Build against the hosted project and upload a preview version (needs Node ≥ 22.19 and `npx wrangler login`):

```sh
set -a; . ./.env; set +a
npm run build:web
npx wrangler versions upload --preview-alias <name>
```

Open `https://<name>-kairos.<account>.workers.dev` in Safari, add it to the Home Screen, and open Kairos from there. Production is untouched. Pull requests get the same kind of preview from CI.

## Face ID after a domain change

The session and the Face ID credential are both tied to the exact domain (browser storage is per domain, and the credential is registered for that hostname). A new domain, such as a custom domain replacing `*.workers.dev`, therefore starts signed out. Add the app to the Home Screen from the new domain, sign in once, and tap **Turn on Face ID**. The old domain's passkey stays in the Passwords app and can be deleted.
