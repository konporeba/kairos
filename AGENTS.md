# Repository Guidelines

Kairos is a single-user, AI-governed task manager (spec: @context/foundation/prd.md). Expo SDK 58 + Expo Router + TypeScript; the first release is the Home Screen web build on Cloudflare Workers static assets, with a Supabase backend (@context/foundation/tech-stack.md, @context/foundation/infrastructure.md). Prioritize mobile-first layouts.

## Hard rules (from the PRD)

- Save a capture before any AI step runs; an AI failure must never drop or hide a task.
- AI never overwrites a date, list or priority the owner set by hand.
- Log every AI change with before/after values so it can be undone.
- The app never sends messages, places orders or pays; it only prepares them.
- AI provider keys never ship in the app bundle; AI calls go through backend functions.

## Expo has changed — do not trust your training data

Expo ships breaking changes every SDK release; never write Expo, EAS or React Native API code from memory. Check the `expo` major in @package.json, then read `https://docs.expo.dev/versions/v<major>.0.0/` and https://docs.expo.dev/llms.txt.

## Commands

- `npx expo install <package>` — always instead of `npm install <package>` (resolves SDK-compatible versions); `npx expo install --fix` repairs mismatches.
- `npm run web` — verify UI changes here first (web ships first); `npx expo start` serves all platforms.
- `npx expo lint` and `npm run typecheck` — run both before declaring any task done.
- `npm run build:web` — stamped single-page export to `dist/` (with `version.json`); keep `web.output: "single"` and edit HTML in `public/index.html`.
- `npm run deploy` — Cloudflare Workers static assets per `wrangler.jsonc` (not Pages, not EAS); needs Node ≥ 22.19 (`nvm use`). CI deploys on merge to `main` (`.github/workflows/ci.yml`).

## Navigation & Structure

- Routes live in `src/app/` (Expo Router; `_layout.tsx` defines navigators); keep components, hooks and utils outside it.
- Name component files in kebab-case under `src/components/`; put web-only variants beside them as `<name>.web.tsx` (see `app-tabs.web.tsx`).
- Product docs live in `context/foundation/`; each change gets its own folder under `context/changes/` (@context/changes/README.md). Never edit `context/archive/`.

## Native builds (deferred)

- Run EAS as `npx eas-cli@latest <command>` once native work starts.
- Never create or edit `ios/` or `android/` by hand — they are generated; configure native behavior in `app.json` and config plugins.
- A library with native code needs a development build (`npx expo run:ios`), not Expo Go. Prefer recommended Expo modules over third-party libraries.

## Testing, CI and commits

- No test runner or CI workflow exists yet; lint + typecheck is the gate until a planned change adds them.
- Use Conventional Commits (`feat:`, `fix:`, `chore:`), one logical change per commit.
