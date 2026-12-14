# Follow-ups from the implementation review

Source: `reviews/impl-review.md` (2026-12-13).

## F9 — Content-Security-Policy → owner-sign-in (F-02)

Add a `Content-Security-Policy` to `public/_headers` once sign-in stores a Supabase session, because an injected script could read it.

- `connect-src` must include the Supabase project origin (hosted URL from `owner-sign-in/setup.md`).
- `index.html` has an inline fallback script (the 8 s "couldn't load — Retry" timer): allow it by hash, or move it to a file.
- Test against the exported Expo bundle locally (`npm run build:web` + `npx wrangler dev`) and on a PR preview before merging — a wrong CSP blanks the app.
- HSTS is not needed on `workers.dev` (the `.dev` TLD is HSTS-preloaded); revisit for a custom domain.
