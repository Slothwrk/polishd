# Polishd Hub Deployment Runbook

## Resources (Separate Staging & Production)

1. **D1 Database**: `polishd-hub-staging` / `polishd-hub-prod`
2. **R2 Bucket (private, no public access)**: `polishd-hub-staging` / `polishd-hub-prod`
3. **Queue + DLQ (dashboard Worker only)**: `polishd-hub-jobs` and `polishd-hub-jobs-dlq`
4. **Cloudflare Access**: Protect `polishd.<domain>/*` with owner email policy; leave `ingest.polishd.<domain>/*` unproxied by Access (authenticated by per-app ingest keys).

## Worker Secrets (Strict Isolation)

### `polishd-hub-ingest` (ONLY these secrets)
- `IP_HASH_PEPPER` (random 32-byte hex string)

Never bind Access, `OWNER_EMAILS`, AI keys, `GITHUB_TOKEN`, or `SHOTS_SERVICE_SECRET` to the ingest Worker.

### `polishd-hub-dashboard`
- `CF_ACCESS_TEAM_DOMAIN`
- `CF_ACCESS_AUD`
- `OWNER_EMAILS`
- Optional: `SHOTS_SERVICE_URL`, `SHOTS_SERVICE_SECRET`, `AI_API_KEY`, `AI_PROVIDER`, `AI_MODEL`, `GITHUB_TOKEN`, `ALERT_WEBHOOK_URL`

## Deploy Order

1. `npx wrangler d1 migrations apply DB --remote -c wrangler.ingest.jsonc`
2. `npm run build`
3. `npx wrangler deploy -c wrangler.ingest.jsonc`
4. `npx wrangler deploy -c wrangler.dashboard.jsonc`

## DLQ Replay & Key Compromise Rotation

- **DLQ Replay**: Inspect failed snapshot/AI messages on `polishd-hub-jobs-dlq`, verify upstream `SHOTS_SERVICE_URL` / `AI_API_KEY` health, and re-trigger the run from the Design & AI UI.
- **Compromised Ingest Key**: Open `/apps/:appId/admin`, click **Rotate** (or **Revoke**), update `POLISHD_HUB_INGEST_KEY` on the host app, and verify with `npx @slothwrk/polishd doctor --url https://<host>`.
