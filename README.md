# Kairos

A single-user, AI-governed task manager. Expo SDK 58 + Expo Router + TypeScript; the web build runs as an iPhone Home Screen app on Cloudflare Workers, with Supabase for data and sign-in. Product spec: `context/foundation/prd.md`. Agent and contributor rules: `AGENTS.md`.

## Local development

Requirements: Node (see `.nvmrc`; `nvm use`) and Docker.

1. Install dependencies: `npm install`.
2. Start local Supabase: `npm run db:start`, then `npm run db:reset` to apply migrations and seed the owner (`owner@kairos.local` / `kairos-local-owner`). Studio: http://127.0.0.1:55323.
3. Copy `.env.example` to `.env.local` and paste the publishable key from `npx supabase status` into `EXPO_PUBLIC_SUPABASE_ANON_KEY`.
4. Run the app: `npm run web`, then sign in as the local owner.

`.env.local` overrides `.env`, so local development always uses the local stack. To build against the hosted project instead, load `.env` into the shell first: `set -a; . ./.env; set +a; npm run build:web`.

## Checks

```sh
npx expo lint && npm run typecheck && npm test && npm run test:db
```

`npm test` runs the unit tests (jest-expo). `npm run test:db` runs the pgTAP database tests against the local stack. They include a guard that fails if any table in `public` lacks row-level security.

## Sign-in and Face ID

- There are no sign-ups. The single owner signs in once per device with email and password.
- On iPhone/iPad, Kairos asks to set up Face ID after sign-in. It then locks on every fresh launch and after more than 5 minutes away. The Mac never locks.
- The session and Face ID are tied to the domain the app runs on. A new domain (for example moving from `*.workers.dev` to a custom domain) starts signed out: sign in once there and turn Face ID on again. Remove the app from the Home Screen and add it again from the new domain.
- Hosted project setup (once): `context/changes/owner-sign-in/setup.md`.

## Deploy

CI (`.github/workflows/ci.yml`) runs the checks, posts a preview per pull request, and deploys `main` to Cloudflare Workers. Manual deploy: `npm run deploy` (Node ≥ 22.19).
