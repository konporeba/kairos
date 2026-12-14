# Cloudflare and CI setup — web-app-delivery-pipeline

One-time setup behind Phase 3. Repeat these steps if the Cloudflare account or the GitHub repo changes.

## Live app

- Production URL: https://kairos.konporeba.workers.dev (Worker `kairos`, `workers.dev` subdomain `konporeba`)
- First deployed by hand on 2026-12-13 with `npm run build:web && npm run deploy`.
- Rollback: `npx wrangler deployments list`, then `npx wrangler rollback <version-id>`.

## Local prerequisites

- Node 22.19 or newer (Wrangler 4.173 refuses older). The repo pins major 22 in `.nvmrc`; run `nvm use` (nvm installs the newest 22.x with `nvm install`).
- `npx wrangler login` once per machine; `npx wrangler whoami` should list the account with `workers (write)`.

## Missing-file 404 (deviation from the plan)

Static-only Workers answer every unmatched request with `index.html` (200), including missing JS bundles. Cloudflare limits the single-page fallback to navigations (`Sec-Fetch-Mode: navigate`) only when the Worker has a script, so `worker/index.ts` exists solely to answer non-navigation misses with 404. Existing files never invoke it.

Checking it with curl: send `-H "Sec-Fetch-Mode: navigate"` for a deep link (expects the app's HTML); without that header an unknown path returns 404, which is correct.

## CI credentials

Create in the Cloudflare dashboard → My Profile → API Tokens → Create Token → template "Edit Cloudflare Workers", limited to this account (no zone needed for `workers.dev`). Then store it with the account id as GitHub Actions secrets:

```sh
gh secret set CLOUDFLARE_API_TOKEN --repo konporeba/kairos      # paste the token when prompted
gh secret set CLOUDFLARE_ACCOUNT_ID --repo konporeba/kairos     # account id from `npx wrangler whoami`
```

Rotate: create a new token, `gh secret set` it, re-run the latest `main` workflow, then delete the old token.

## Deviations from the plan

Recorded here so the plan stays readable; each was verified live or in CI.

1. **Missing-file 404 Worker script** (`worker/index.ts`, `"main"` in `wrangler.jsonc`) — the plan's Key Discovery that the single-page fallback serves `index.html` only to navigations is true only when the Worker has a script (see above).
2. **`"previews": {}` in `wrangler.jsonc`** — `wrangler preview` refuses to run without a `previews` block, even an empty one; `preview_urls: true` alone is not enough.
3. **`BUILD_SHA` override** (`scripts/build-web.sh`, `ci.yml` checks job) — on `pull_request` events `GITHUB_SHA` is GitHub's temporary merge commit, so PR builds are stamped with the PR head commit instead.
4. **Concurrency keyed by event and head branch** (`ci.yml`) — a closed PR's run reports `github.ref` as `refs/heads/main`; with a per-ref group, PR cleanup cancelled the PR #2 deploy.
5. **Node ≥ 22.19** (`.nvmrc`, `engines`) and **GitHub action versions** moved off the deprecated Node 20 runtime.
6. **Silent activation** (`GET_VERSION` message) — when the waiting worker is the build already running (the page loaded the new `index.html` from the network), it is activated without a banner or reload.
7. **5-second navigation timeout** (`scripts/build-sw.mjs`) — on a slow network the cached shell is shown instead of waiting indefinitely; the network response is used when it arrives first.
8. **Shell cached as `/`** — Workers redirect `/index.html` to `/` (auto-trailing-slash), and a redirected response may not answer a navigation, so the service worker precaches and serves `/` (impl review F1).
9. **Update-flow hardening** (impl review F2–F4) — storage errors fall back to the banner; the update listener is attached before any await; other open copies of an old build reload when a new version takes over.
10. **Least-privilege CI token** (impl review F5) — only the preview job may write PR comments.
