# Polishd Hub Security Model

## Core Boundaries

1. **Tenant Derivation**: Ingest derives `app_id` exclusively from the authenticated `plh_*` key hash; payload tenant fields are ignored.
2. **Secret Isolation**: The ingest Worker never receives Access, AI, GitHub, or snapshot secrets. Plaintext ingest keys are displayed once at creation/rotation and stored only as SHA-256 hashes + 12-char prefix.
3. **Dashboard Auth**: Every `/api/*` route validates Cloudflare Access RS256 JWTs (`iss`, `aud`, `exp`, `nbf`, `kid` JWKS rotation) and `OWNER_EMAILS`, plus requires `X-Polishd-Request: 1` on mutating requests.
4. **Privacy Minimization**: No raw visitor IPs in D1 or logs (keyed HMAC-SHA256 only for rate limiting), query strings and fragments stripped from paths, text capped at 120 chars, selectors at 300 chars, `design_scan` at 32 KB.
5. **Private Storage**: Snapshots, exports, and control-plane backups live in private R2 and stream only through owner-authenticated dashboard routes that verify `app_id` ownership.
