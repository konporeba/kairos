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
