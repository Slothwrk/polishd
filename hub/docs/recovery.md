# Polishd Hub Backup & Recovery Procedures

## Daily Control-Plane Backups

The ingest Worker cron (`15 2 * * *` UTC) runs `backupControlPlane()`, writing a redacted JSONL backup to private R2 at:

```text
backups/control-plane-YYYY-MM-DD.jsonl
```

Included tables: `apps`, `ingest_keys` (metadata only — `secret_hash` and plaintext keys are never exported), and `app_meta`.

## D1 Time Travel (Point-in-Time Recovery)

D1 Paid includes 30-day Time Travel at `$0` additional cost:

```bash
# Inspect latest bookmark before any risky operation
npx wrangler d1 time-travel info polishd-hub-prod

# Restore to a specific timestamp or bookmark
npx wrangler d1 time-travel restore polishd-hub-prod --timestamp="2026-12-06T00:00:00Z"
```

## Restoring Control-Plane Metadata from R2

1. Download the desired `backups/control-plane-YYYY-MM-DD.jsonl` object with `wrangler r2 object get`.
2. Re-apply `apps` and `app_meta` rows into D1.
3. Mint fresh ingest keys for each app via the Hub Admin UI (old plaintext keys are never backed up).
