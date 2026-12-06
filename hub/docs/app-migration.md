# Host App Migration to Polishd Hub

## Environment Variables (Server-Only — Never `NEXT_PUBLIC_*`)

```bash
POLISHD_MODE=hub
POLISHD_HUB_URL=https://ingest.polishd.example.com
POLISHD_HUB_INGEST_KEY=plh_...
POLISHD_HUB_DASHBOARD_URL=https://polishd.example.com/apps/<appId>
```

## Rollback / Kill Switch

Set `POLISHD_HUB_ENABLED=false` to immediately stop forwarding without redeploying code. Host app pages and `/api/polishd` continue returning `200` even if the Hub is unreachable.

## Verification Checklist

1. Confirm `POLISHD_HUB_INGEST_KEY` is never referenced in client components or `NEXT_PUBLIC_*`.
2. Run `npx @slothwrk/polishd doctor --url https://<your-app>` and confirm `/v1/probe` records `doctor_probe` in Hub `app_meta`.
3. Open `https://polishd.example.com/apps/<appId>` and confirm live events appear under Capture Health.
4. Confirm embedded `node:sqlite` / Postgres store is not opened in Hub mode.
