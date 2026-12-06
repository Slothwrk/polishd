# Polishd Hub Production Verification Matrix

## Automated Security & Architecture Verification

| Control | Test Suite | Status |
|---|---|---|
| Tenant isolation (raw + rollups + SQL injection paths) | `hub/tests/analytics-isolation.test.ts`, `hub/tests/security-matrix.test.ts` | Automated |
| Direct D1 atomic batching (200 events, `200` duplicate batch) | `hub/tests/ingest.test.ts`, `hub/tests/security-matrix.test.ts` | Automated |
| Key hashing, rotation, revocation, `last_used_at` throttling | `hub/tests/keys.test.ts`, `hub/tests/admin-api.test.ts` | Automated |
| Access RS256 JWT + `OWNER_EMAILS` + CSRF header | `hub/tests/access-jwt.test.ts`, `hub/tests/dashboard-api.test.ts` | Automated |
| Privacy jobs (rollups, bounded retention, export, deletion, backup) | `hub/tests/privacy-jobs.test.ts` | Automated |
| Queued snapshots, off-origin rejection, `SHOTS_SERVICE_SECRET` | `hub/tests/snapshots.test.ts`, `service/lib/auth.test.ts` | Automated |
| Opt-in AI & GitHub allowlist + secret redaction | `hub/tests/ai-integration.test.ts`, `hub/tests/github-integration.test.ts` | Automated |
| Wrangler config & worker secret isolation | `hub/tests/config-review.test.ts`, `hub/tests/alerting.test.ts` | Automated |

## Pre-Cutover Staging Gates (Run Once Cloudflare Staging Credentials Are Provisioned)

1. Run `HUB_URL=https://ingest-staging... HUB_KEY=plh_... node hub/scripts/load-test.mjs` and verify ingest p95 < 100ms and $0 projected Workers Paid overage.
2. Verify Access-protected staging dashboard login, key rotation, snapshot capture, and export/deletion flows in browser E2E.
3. Rehearse D1 Time Travel bookmark inspection and `backups/control-plane-*.jsonl` retrieval.
