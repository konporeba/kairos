# Repository Guidelines

Kairos is a single-user, AI-governed task manager (spec: @context/foundation/prd.md). Expo SDK 58 + Expo Router + TypeScript; first release: Home Screen web build on Cloudflare Workers static assets, Supabase backend (@context/foundation/tech-stack.md, @context/foundation/infrastructure.md). Mobile-first layouts.

## Hard rules (from the PRD)

- Save a capture before any AI step; an AI failure never drops or hides a task.
- AI never overwrites a date, list or priority the owner set by hand — except the nightly overdue roll-over (FR-024), which moves an overdue due date to today (the next work day on a rest day), logs it in `ai_changes` with before/after, and counts it as a postponement; the owner picks another date with Move to…. Closing a day (S-22) likewise gives open undated tasks captured that day the next work day as their start date, logged in `ai_changes`.
- The owner's AI tools (S-18, MCP server `kairos-mcp`) act as the owner: their edits may change what the owner set, and each one goes through `public.apply_agent_changes`, logged in `ai_changes` with the tool's name (one batch per call, undoable). A tool's OAuth token (it has a `client_id` claim) reaches data only through `kairos-mcp`: a PostgREST pre-request check and a restrictive "no tool tokens" policy on every `public` table refuse it everywhere else, and `npm run test:db` fails when a new table lacks that policy. The in-app chat (S-17, edge function `task-chat`) acts as the owner the same way: every change goes through `public.apply_agent_changes` as the AI tool `kairos-chat` ("Kairos chat" in AI activity), undoable; the server, not the model, holds back deletes and changes to more than 5 tasks in one message until the owner's Confirm.
- Log every AI change with before/after values so it can be undone.
- The app never sends messages, places orders or pays; it only prepares them.
- AI provider keys never ship in the app bundle; AI calls go through backend functions.
- Every table in `public` has RLS with `owner_id = auth.uid()` policies; `npm run test:db` fails otherwise. Secrets never use `EXPO_PUBLIC_`.
- Supabase stays on the Free plan: no Supabase backups (`ops/backup/` is the only one), 500 MB database, 1 GB storage / 50 MB per file (compress uploads on the device), 5 GB egress a month, pause after 7 idle days. Plan within these; see `context/foundation/infrastructure.md` § Supabase plan: Free.
- Every scheduled job inserts a `job_runs` row (ok or failed) when it finishes and is listed in `JOBS` (`src/lib/job-health.ts`), so the app can warn when it fails or stops. Backups: `ops/backup/`.

## Expo has changed — do not trust your training data

Never write Expo, EAS or React Native API code from memory. Check the `expo` major in @package.json, then read `https://docs.expo.dev/versions/v<major>.0.0/` and https://docs.expo.dev/llms.txt.

## Commands

- `npx expo install <package>` — never `npm install <package>`; `--fix` repairs mismatches.
- `npm run web` — verify UI changes here first.
- `npx expo lint`, `npm run typecheck`, `npm test`, `npm run test:db` (pgTAP, Docker), `npm run test:functions` (Deno, edge functions in `supabase/functions/`) — all pass before a task is done.
- `npm run db:start` / `db:reset` — local Supabase (ports 553xx, seeded owner); schema changes go in `supabase/migrations/`.
- `npm run build:web` — stamped single-page export to `dist/`; keep `web.output: "single"`, edit HTML in `public/index.html`.
- `npm run deploy` — Workers static assets per `wrangler.jsonc` (not Pages/EAS); Node ≥ 22.19 (`nvm use`). CI deploys on merge to `main`. A new domain starts signed out (sessions and Face ID are per domain).

## Navigation & Structure

- Routes only in `src/app/` (Expo Router); components, hooks and utils live outside it.
- Kebab-case component files under `src/components/`; platform variants sit beside them as `<name>.web.ts(x)` (see `src/lib/supabase.web.ts`).
- Product docs: `context/foundation/`; one folder per change under `context/changes/` (@context/changes/README.md). Never edit `context/archive/`.

## Native builds (deferred)

- EAS via `npx eas-cli@latest`. Never hand-edit generated `ios/`/`android/`; use `app.json` and config plugins.
- Native-code libraries need a development build (`npx expo run:ios`), not Expo Go. Prefer Expo modules.

## Testing, CI and commits

- CI runs lint, typecheck, `npm test` and the web build; `test:db` runs locally.
- Conventional Commits (`feat:`, `fix:`, `chore:`), one logical change each.
