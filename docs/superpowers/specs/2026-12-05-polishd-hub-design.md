# Polishd Hub Design

**Status:** revised for approval  
**Date:** 2026-12-05 (revised 2026-12-06)  
**Owner audience:** private internal use by Slothwrk/dbugshe2 apps, not a public SaaS

## Intent

Build **Polishd Hub**, a standalone multi-app analytics and design-review service that lets every owned Next.js app send Polishd events to one private control plane instead of running an embedded analytics store in each app — while staying at **$0 above the existing Cloudflare Workers Paid ($5/month) account cost** (shared with other owned Workers apps).

The immediate technical driver is real: Polishd's current production store requires Node SQLite or Postgres, so it cannot capture production analytics inside the current Cloudflare Workers deployments. A hub moves the storage and dashboard out of the hosted apps while preserving first-party, privacy-respecting capture.

## Product shape

- `hub/` is a new standalone deployable app inside the existing private `Slothwrk/polishd` repository, following the established `service/` pattern.
- The existing `@slothwrk/polishd` package remains the client/embedded integration package used by apps such as Spen.
- Apps keep a same-origin `/api/polishd` endpoint. In hub mode that endpoint becomes a server-side proxy to the hub rather than a local database writer.
- The central dashboard is proposed at `https://polishd.maroof.sh` behind Cloudflare Access.
- The ingest API is proposed at `https://ingest.polishd.maroof.sh` and accepts only server-to-server traffic bearing per-app ingest keys (or an optional Cloudflare Service Binding for owned Cloudflare Workers host apps).
- D1 is the system of record for relational data. Analytics ingest writes directly to D1 via atomic `db.batch()` (no per-batch Queue or R2 pass-through).
- A small Cloudflare Queue (`polishd-hub-jobs` + DLQ) handles low-volume async snapshot and AI review runs on the dashboard Worker.
- R2 is used only for snapshot images, owner-triggered exports, and daily control-plane/rollup JSONL backups. No external analytics database or Durable Object is introduced.

These names are implementation defaults, not user-confirmed branding or DNS decisions. They are chosen so the plan is executable without further product input.

## Goals

1. Capture production analytics from apps hosted on Cloudflare Workers without requiring `node:sqlite` or Postgres in those apps.
2. Serve multiple owned apps from one private Polishd dashboard at **$0 above Cloudflare Workers Paid ($5/month)**.
3. Keep app data isolated by a server-enforced `app_id` boundary even though the initial user is the owner.
4. Use D1 for application metadata, ingest state, events, settings, snapshots metadata, AI run metadata, audit logs, retention state, and daily rollups.
5. Keep visitor capture pseudonymous, first-party, minimal, and free of cross-app tracking.
6. Keep all external AI, GitHub, and snapshot behavior explicitly opt-in and auditable.
7. Provide production-grade retention, deletion, export, backup/recovery, observability, rate limiting, secret handling, and abuse resistance for an internal tool.
8. Preserve the existing embedded/self-hosted Polishd mode for local development and for apps that are not migrated.

## Non-goals

- No public sign-up, billing, customer organizations, or multi-customer SaaS features.
- No cross-customer benchmarking, advertising, tracking pixels, or resale of analytics data.
- No cross-app visitor identity or session stitching.
- No session replay, screen recording, heatmap video, form-value capture, or keystroke capture.
- No public dashboard access.
- No multi-user roles or `app_memberships` in v1 (deferred; `OWNER_EMAILS` is the single authorization rule, and `app_id` stays mandatory on every tenant table so per-app roles can be added as an additive migration later).
- No migration of existing embedded analytics data required for launch; old local data can remain local.
- No guarantee of exact-once event delivery. The target is idempotent at-least-once ingestion with duplicate suppression.

## Anti-goals

The project fails even if it technically works if any of the following are true:

- A browser can choose or forge the app/tenant its events belong to.
- A leaked ingest key cannot be revoked without redeploying the affected app.
- One app's dashboard query can read another app's rows.
- Raw IPs, user agents, form values, cookies, localStorage, or secrets are stored in event payloads.
- Cloudflare Worker isolate reuse can leak request or tenant state through module-level mutable state.
- AI or snapshot features silently send data to external services.
- D1 write pressure grows unbounded because raw events are kept forever with no rollups or retention.
- The system fails closed by taking down a host app; analytics failure must remain non-fatal to the app being measured.
- Ingest traffic triggers avoidable Cloudflare overage bills (Durable Objects, high-volume Queues, or per-batch R2 Class A writes).

## Constraints

- D1 is required as the relational database.
- Cloudflare Workers is the deployment platform, budgeted to **$0 above Workers Paid ($5/mo)** across account-wide allowances shared with other owned apps.
- The initial actor is the owner only; Cloudflare Access + `OWNER_EMAILS` allowlist is the identity and authorization boundary.
- Host apps are currently Next.js App Router apps, commonly deployed through OpenNext on Cloudflare Workers.
- The existing private fork has no telemetry and must remain that way.
- Secrets must never be committed, placed in `NEXT_PUBLIC_*` variables, or stored as plaintext in D1.
- Worker secret isolation: the `ingest` Worker must never have Access, AI, GitHub, or Snapshot secrets bound to it.
- Cloudflare Workers best practices apply: generated binding types, current compatibility date, structured logs with explicit sampling, Workers Logs and Traces enabled, no unbounded body buffering, no floating promises, no hand-written duplicated `Env` interface, and Web Crypto for security-sensitive comparisons/tokens.
- The hub itself is Workers-native TypeScript. It does not require Next.js, server rendering, SEO, or a framework adapter. Host apps remain Next.js apps; only their small embedded proxy package is Next-specific.

## Scale envelope and $0 cost budget for the first production release

The system is designed and tested for this private internal envelope, not internet-scale SaaS traffic:

- up to 10 registered apps;
- up to 1,000,000 accepted events per month across all apps (~250k–450k batches/month);
- up to 200 events per client batch, matching the existing ingest cap;
- short bursts of 20 valid batches per second across all apps without dropping valid traffic;
- common dashboard reads complete in under 2 seconds at the test envelope on staging-sized data;
- raw event retention defaults to 30 days per app, configurable per app (7–365 days);
- daily rollups retained for 13 months and queried for ranges extending past raw retention;
- audit and security-event retention of 12 months.

### Cloudflare Workers Paid ($5/mo) account-wide cost budget

| Resource | Workers Paid included (account-wide) | Hub expected usage at envelope | Overage risk |
|---|---|---|---|
| Workers requests | 10M requests/mo | ~0.5M–1.0M/mo (ingest + dashboard + cron) | $0 |
| D1 rows read / written | 25B reads, 50M writes/mo | <50M reads, ~2–3M writes/mo | $0 |
| D1 storage | 5 GB | ~0.3–1.5 GB (30d raw + 13m rollups) | $0 |
| Workers Rate Limiting binding | Included (`ratelimits`) | Per-key, per-IP, invalid-auth limits | $0 |
| Cloudflare Queues (`polishd-hub-jobs`) | 1M ops/mo (3 ops/message) | ~100–500 snapshot/AI jobs/mo (<1.5k ops) | $0 |
| R2 storage / Class A / Class B | 10 GB, 1M Class A, 10M Class B | Snapshots, exports, daily backups (<5k Class A/mo) | $0 |
| Cloudflare Access (Zero Trust Free) | Up to 50 users | 1 owner | $0 |
| Workers Logs & Traces | Observability included tier | Explicit `head_sampling_rate` (`0.1` ingest, `1.0` dashboard) | $0 |
| Durable Objects | Not used | 0 | $0 |

These are engineering test targets, not claims about Cloudflare platform limits. The implementation includes load tests at this envelope and must either pass or reduce the documented envelope before launch.

## Approaches considered

### A. Keep embedding Polishd in each app

Current model. Simple and private, but production capture cannot run inside Cloudflare Workers apps because the store needs Node SQLite or networked Postgres. Also fragments dashboards and settings across apps. Rejected as the main architecture, retained as local-development mode.

### B. Direct browser ingestion into the hub

Browsers post directly to `ingest.polishd.maroof.sh` with a public write key. Causes third-party blocking, cross-site cookie restrictions, public key leakage, weaker origin enforcement, and a larger abuse surface. Rejected.

### C. First-party proxy plus central hub with direct D1 batch ingest — chosen

Each app keeps `/api/polishd` as a same-origin endpoint. That endpoint mints/reads the first-party session cookie, validates the batch shape (256 KiB cap), then forwards it server-to-server to the hub with a secret per-app ingest key (over HTTPS or an optional Cloudflare Service Binding). The hub derives `app_id` only from the authenticated key, enforces rate limits via Cloudflare's built-in Workers Rate Limiting binding, applies deterministic per-session sampling, and writes `ingest_batches` + `events` atomically in one D1 `db.batch()`.

Why direct D1 instead of Queues + R2 archive on the ingest hot path:
- Cloudflare Queues charges 3 ops per message (1M ops/mo account-wide = 333k messages/mo), which 1M events in small 10-second batches can exceed before other apps use Queues.
- Writing every batch to R2 consumes Class A ops ($4.50/M rounded up after 1M) and retains raw visitor events past shorter per-app retention windows.
- Direct atomic `db.batch()` handles 20 batches/sec burst easily (~5–15ms per batch), gives exact synchronous `202` accepted vs `200` duplicate responses with no race window, and relies on D1 Time Travel (30-day PITR included at $0) + daily control-plane backups.
- Queues are reserved for the **low-volume `jobs` Queue** (snapshot and AI runs, <1.5k ops/mo), where they solve Workers' 30-second `ctx.waitUntil()` cutoff against the 55-second Vercel snapshot service.

### D. Separate D1 database per app

Stronger physical isolation but multiplies migrations, bindings, provisioning, and backup handling. Since all initial apps belong to the same owner, shared D1 with strict tenant-first schema and cross-app isolation tests is sufficient. Rejected for v1; mandatory `app_id` keeps this revisitable.

### E. Durable Object rate limiter

Gives strict global rate limiting across colos, but adds 2 DO RPC calls per ingest request and exposes the account to DO request/duration overages under unauthenticated floods. Replaced by Cloudflare's native **Workers Rate Limiting binding** (`ratelimits`) + optional WAF rules at $0.

### F. Workers-native dashboard and API — chosen for the hub itself

The hub does not need Next.js routing, SEO, server rendering, or server actions. A Workers-native API plus a React/Vite single-page dashboard gives direct access to D1, Queues, R2, cron, request objects, bindings, and crypto without a Next compatibility adapter, and avoids reusing the embedded dashboard's singleton server-action architecture.

## Chosen architecture

```text
Visitor browser
  │ same-origin events, first-party cookie only
  ▼
Host app /api/polishd proxy
  │ server-to-server HTTPS (or optional CF Service Binding)
  │ Authorization: Bearer <per-app ingest key>
  ▼
ingest.polishd.maroof.sh  (native TypeScript Worker — no Access/AI/GitHub/Snapshot secrets)
  │ rate-limit (Workers Rate Limiting binding) → authenticate key → resolve app_id
  │ validate/sanitize → deterministic session sample → atomic D1 db.batch()
  │ returns 202 accepted or 200 duplicate (or 200 probe for /v1/probe)
  ▼
Cloudflare D1 (with 30-day Time Travel) ◄─── scheduled cron on ingest Worker
  ▲                                           (daily rollups, bounded retention,
  │ tenant-scoped reads/actions                daily JSONL control-plane backup to R2)
  ▼
polishd.maroof.sh dashboard/API + React/Vite SPA
  │ behind Cloudflare Access + independent JWT validation + OWNER_EMAILS
  │ enqueues snapshot & AI runs → small Cloudflare Queue (polishd-hub-jobs + DLQ)
  ▼
jobs Queue consumer (in dashboard Worker)
  │ calls Vercel shots service (shared bearer secret) / AI provider
  │ writes snapshot WebPs to private R2, updates run status in D1
```

Optional external systems remain explicitly opt-in:

- self-hosted snapshot rendering service (`service/` on Vercel, authenticated with `SHOTS_SERVICE_SECRET`);
- AI provider selected in settings;
- GitHub issue filing.

## Repository and deployment layout

Use the existing private repository `Slothwrk/polishd`:

```text
/                         existing @slothwrk/polishd package
/service/                 existing self-hosted screenshot service (Vercel)
/hub/                     new standalone hub application
  src/                    React/Vite owner dashboard single-page app
  worker/                 native dashboard API, ingest, jobs queue consumer, and cron Worker modules
  migrations/             D1 migrations
  tests/                  contract, runtime, security, and load tests
  wrangler.ingest.jsonc   ingest + cron worker configuration
  wrangler.dashboard.jsonc dashboard API + static assets + jobs queue worker configuration
```

`hub/` is private and excluded from the published package tarball. The existing package remains publishable independently.

## Trust boundaries and secret isolation

1. **Browser to host app:** untrusted input, same-origin and first-party. The browser never receives an ingest secret.
2. **Host app to hub ingest:** server-to-server, authenticated by a secret per-app key. The hub trusts the key only to identify the app, not to validate event contents.
3. **Ingest Worker isolation:** binds only D1, R2 (for cron backups and retention snapshot cleanup), Workers Rate Limiting bindings, and `IP_HASH_PEPPER`. It must **never** receive `ACCESS_*`, `OWNER_EMAILS`, `SHOTS_SERVICE_SECRET`, AI provider keys, or GitHub tokens.
4. **Owner to dashboard:** Cloudflare Access is the outer authentication boundary. The dashboard Worker validates the Access JWT independently; a missing or invalid token is denied even if routing misconfigures Access.
5. **Dashboard Worker to `jobs` Queue / external services:** outbound AI/GitHub/snapshot traffic is disabled until configured, runs only from the `dashboard` Worker (and its `jobs` Queue consumer), and is recorded in audit logs.

## Identity and access model

### Owner/admin authentication

Cloudflare Access protects the dashboard origin (`polishd.maroof.sh`). The dashboard Worker validates the Access JWT independently on every `/api/*` request:

- read the JWT from Cloudflare Access's standard `Cf-Access-Jwt-Assertion` header or `CF_Authorization` cookie;
- validate RS256 issuer, audience, expiry/not-before, signature, and key rotation against the Cloudflare Access team keys, caching public keys without trusting unvalidated JWT headers beyond key selection;
- reject `alg=none`, unexpected algorithms, missing, expired, wrong-audience, wrong-issuer, or unsigned tokens;
- authorize solely against `OWNER_EMAILS` (comma-separated lowercase allowlist configured via Worker config/secret, never hard-coded in source);
- use the verified email/subject for audit attribution.

Note on static assets: Cloudflare Access protects the domain at the edge before Workers Static Assets are served. All `/api/*` requests always execute the Worker and enforce `requireOwner`.

### App identity

An app row represents the tenant boundary. There is no browser-selected tenant. The ingest key lookup yields exactly one `app_id`.

### Future users (deferred)

`app_memberships` is intentionally deferred from v1 to avoid split-brain authorization while there is a single owner. Because every tenant table carries `app_id` and Access already supplies verified email/subject, per-app `owner`/`viewer` roles can be added later via a single additive migration.

## Ingest protocol

### Package-to-hub batch ingest

`POST /v1/ingest`

Headers:

- `Authorization: Bearer <ingest key>`;
- `Content-Type: application/json`;
- `X-Polishd-Protocol: 1`.

Body:

```json
{
  "v": 1,
  "batch_id": "uuid generated by the client/proxy protocol",
  "session_id": "opaque first-party session id",
  "build": "optional sanitized build label",
  "sent_at": 1764890000000,
  "events": []
}
```

Rules:

- `batch_id` is required for new clients. The client generates a UUID per serialized flush and preserves it across network-rejection retry of that same flush. Older batches without one are accepted through a compatibility path and receive a proxy-generated ID.
- `session_id` is opaque, alphanumeric/dash/underscore, maximum 64 chars. It is pseudonymous and scoped to one app.
- `events` is capped at 200 after validation; oversized (>256 KiB) or malformed batches are rejected according to explicit protocol rules, never silently half-validated.
- The hub ignores any tenant/app field in the payload (`app_id`, `tenant_id`, `account`, `project`).
- `sent_at` is informational; storage uses server `received_at` for retention and receive-time queries.
- Server-side sampling: if `apps.capture_sample_rate < 1`, the ingest Worker computes a deterministic score from `SHA-256(app_id + ":" + session_id)` and drops the batch consistently for that entire session, returning `202 { ok: true, status: "sampled_out", stored: 0 }`.

### Doctor probe endpoint

`POST /v1/probe`

Headers: same `Authorization: Bearer <ingest key>` and `X-Polishd-Protocol: 1`.

Purpose: supports `npx @slothwrk/polishd doctor --url https://<host-app>` in hub mode. Authenticates the ingest key, checks app enabled state, writes `app_meta` key `doctor_probe = String(Date.now())` to prove D1 writability without inserting into `events`, and returns `200 { ok: true, status: "probe" }`.

### Responses

- `202` accepted and stored (`{ ok: true, status: "accepted", stored: N }`) or sampled out (`{ ok: true, status: "sampled_out", stored: 0 }`);
- `200` duplicate batch acknowledged (`{ ok: true, status: "duplicate", stored: 0 }`) or probe succeeded (`{ ok: true, status: "probe" }`);
- `400` malformed body or protocol;
- `401` unknown/revoked key;
- `403` disabled app or key not permitted;
- `413` body too large (>256 KiB);
- `429` rate limited;
- `5xx` transient hub failure.

Responses never include secrets, raw payloads, or cross-app state.

## Host package changes

The existing `@slothwrk/polishd` package gains a hub mode while preserving embedded mode.

New non-secret configuration:

- `POLISHD_MODE=embedded|hub` (optional; inferred as `hub` when both `POLISHD_HUB_URL` and `POLISHD_HUB_INGEST_KEY` are set, unless `POLISHD_MODE=embedded` or `POLISHD_HUB_ENABLED=false`);
- `POLISHD_HUB_ENABLED=false` explicit kill switch;
- `POLISHD_HUB_URL=https://ingest.polishd.maroof.sh`;
- `POLISHD_HUB_TIMEOUT_MS` (default `2500`, max `5000`);
- `POLISHD_HUB_DASHBOARD_URL=https://polishd.maroof.sh` for the embedded app dashboard link.

New secrets in each host app:

- `POLISHD_HUB_INGEST_KEY` — server-only Worker secret (never in `PolishdConfig` or `NEXT_PUBLIC_*`).

Optional Cloudflare Workers optimization:

- `createPolishdRoute` accepts an optional `hubFetcher?: typeof fetch` (or binds a Cloudflare Service Binding `fetcher.fetch` when passed by a Workers host app like Spen) so owned Workers apps can reach the ingest Worker over internal routing without public internet round-trips while keeping the exact same protocol and auth header.

Behavior:

- In embedded mode, current behavior is unchanged.
- In hub mode, `/api/polishd` enforces the **256 KiB** body cap, mints/reads the same first-party cookie, handles doctor probes (`probe: true` or `/__polishd_doctor`) by calling `POST /v1/probe`, validates/sanitizes normal batches and forwards them to `POST /v1/ingest`, and never opens the local SQLite/Postgres store.
- If the hub is unreachable, the host app returns HTTP 200 client-safe drop result so analytics never breaks user traffic, and emits a redacted server-side structured diagnostic log.
- In hub mode, the embedded `/polishd` page (after its existing access check) renders a small "Open Polishd Hub" panel linking to `POLISHD_HUB_DASHBOARD_URL` instead of opening the local store or exposing local AI settings.

## Implementation technology decisions

- Language: TypeScript strict mode.
- API workers: Hono on Cloudflare Workers for routing/middleware, with small explicit modules.
- Validation: Zod 4.5.0 or later for admin/API inputs; hot event validation uses the shared sanitizer extracted from `src/server/ingest.ts` with equivalent contract tests.
- Dashboard client: React + Vite + react-router, served as Workers Static Assets by the dashboard Worker.
- Tests: Vitest plus Cloudflare's Workers runtime test integration (`@cloudflare/vitest-pool-workers`) for D1/Queue/R2/cron behavior; existing package tests continue to use Node's test runner.
- Database access: prepared D1 statements through small repository modules. No ORM in v1; SQL is explicit, indexed, and reviewable.
- D1 parameter-limit rule: D1 enforces **100 bound parameters per SQL statement**. Batch event inserts must bind **one prepared `INSERT` per event** inside a single `db.batch([...])` (never dynamic multi-row `VALUES` exceeding 7 rows).
- Dependency posture: only battle-tested dependencies needed by the hub; no telemetry, analytics SDKs, or hosted error-reporting SDKs.

## Data minimization and privacy rules

Hard requirements:

- Do not store raw IP addresses. Rate limiting uses Workers Rate Limiting keyed by HMAC-SHA256 IP hash; stored security logs contain only keyed hashes with rotation.
- Do not store full user agents. Store coarse derived device buckets only.
- Do not store cookies, headers, localStorage, sessionStorage, form values, passwords, tokens, or keystrokes.
- Event text remains capped as in the existing ingest pipeline (120 chars).
- Paths are sanitized to strip query strings and fragments before storage unless an explicit per-app privacy setting allowlists selected query keys. Default: no query strings.
- Selectors are capped (300 chars) and must not include attributes such as `value`, `data-token`, or credential-like content.
- Session IDs are random, app-scoped, rotate on the existing cookie lifetime policy, and are never joined across apps.
- AI prompts and snapshot URLs may contain page content; external use is disabled until the owner enables it per app.
- Security logs record metadata and reasons, never raw payloads or secrets.

## D1 schema design

### `apps`

- `id TEXT PRIMARY KEY`
- `slug TEXT NOT NULL UNIQUE`
- `name TEXT NOT NULL`
- `origins TEXT NOT NULL` — JSON array of allowed public origins, used for diagnostics and snapshot validation
- `enabled INTEGER NOT NULL DEFAULT 1`
- `retention_days INTEGER NOT NULL DEFAULT 30`
- `capture_sample_rate REAL NOT NULL DEFAULT 1`
- `settings TEXT NOT NULL DEFAULT '{}'` — JSON for non-secret per-app settings (e.g. `snapshotsEnabled`, `aiEnabled`, `githubEnabled`, `githubRepo`, `allowedQueryKeys`)
- `created_at INTEGER NOT NULL`
- `updated_at INTEGER NOT NULL`
- `disabled_at INTEGER`

### `ingest_keys`

- `id TEXT PRIMARY KEY`
- `app_id TEXT NOT NULL REFERENCES apps(id)`
- `prefix TEXT NOT NULL` — first 12 chars including `plh_`
- `secret_hash TEXT NOT NULL UNIQUE` — SHA-256 hex digest of plaintext key
- `created_at INTEGER NOT NULL`
- `rotated_at INTEGER`
- `revoked_at INTEGER`
- `last_used_at INTEGER` — updated at most once every 5 minutes per key (throttled to avoid hot-row write contention on D1)

Plaintext keys are shown once at creation and never stored. Format: `plh_` + 64 lowercase hex characters (32 random bytes from Web Crypto). Constant-time comparison is used after hash lookup.

### `ingest_batches`

- `app_id TEXT NOT NULL REFERENCES apps(id)`
- `batch_id TEXT NOT NULL`
- `session_id TEXT NOT NULL`
- `event_count INTEGER NOT NULL`
- `build TEXT`
- `received_at INTEGER NOT NULL`
- `status TEXT NOT NULL` — `accepted` or `sampled_out`
- `reason TEXT`
- `PRIMARY KEY (app_id, batch_id)`

This table is the atomic deduplication boundary and forensic record. It does not contain raw events.

### `events`

- `id INTEGER PRIMARY KEY AUTOINCREMENT`
- `app_id TEXT NOT NULL REFERENCES apps(id)`
- `batch_id TEXT NOT NULL`
- `session_id TEXT NOT NULL`
- `type TEXT NOT NULL`
- `ts INTEGER NOT NULL`
- `path TEXT NOT NULL`
- `selector TEXT`
- `component TEXT`
- `text TEXT`
- `value REAL`
- `meta TEXT` — JSON string
- `received_at INTEGER NOT NULL`
- `build TEXT`

Required tenant-first indexes:

- `(app_id, received_at)`
- `(app_id, path, received_at)`
- `(app_id, type, received_at)`
- `(app_id, session_id, received_at)`
- `(app_id, build, received_at)`

Unqualified event queries are prohibited by code review and static guard tests.

### `app_meta`

- `app_id TEXT NOT NULL REFERENCES apps(id)`
- `key TEXT NOT NULL`
- `value TEXT NOT NULL`
- `updated_at INTEGER NOT NULL`
- `PRIMARY KEY (app_id, key)`

Used for `doctor_probe`, capture-health records, cached non-secret summaries, and feature-state metadata.

### `audit_log`

- `id INTEGER PRIMARY KEY AUTOINCREMENT`
- `actor TEXT NOT NULL` — verified email/subject or `system`
- `action TEXT NOT NULL`
- `app_id TEXT`
- `target_type TEXT`
- `target_id TEXT`
- `meta TEXT` — redacted JSON metadata
- `created_at INTEGER NOT NULL`

Audit key creation/rotation/revocation, app creation/update/disable, export/delete/retention changes, AI use, snapshot capture, GitHub issue filing, and security-relevant denials.

### `security_events`

- `id INTEGER PRIMARY KEY AUTOINCREMENT`
- `kind TEXT NOT NULL`
- `app_id TEXT`
- `key_prefix TEXT`
- `reason TEXT NOT NULL`
- `ip_hash TEXT` — keyed, rotated HMAC-SHA256 hash only; nullable
- `created_at INTEGER NOT NULL`

### Rollup tables

- `daily_page_rollups(app_id, day, path, daily_sessions, page_views, rage_clicks, dead_clicks, scroll_depth_sum, scroll_depth_count, PRIMARY KEY (app_id, day, path))`
- `daily_type_rollups(app_id, day, type, count, PRIMARY KEY (app_id, day, type))`

Rollup jobs are idempotent by `(app_id, day)` using `INSERT ... ON CONFLICT DO UPDATE` and always run before raw event retention deletes.

**Rollup read semantics:**
- For ranges within raw retention (e.g. ≤30 days and no build filter forcing raw-only), dashboard queries read `events` for full fidelity (exact unique `sessions`, elements, journeys, devices, builds, friction).
- For ranges extending past raw retention (e.g. 90d / 12m), trend and page-summary endpoints read `daily_page_rollups` and `daily_type_rollups` and clearly mark `daily_sessions` as a per-day session count (never claiming exact multi-day distinct visitors).

### Snapshots, AI, and Export run tables

- `snapshot_runs(id, app_id, actor, origin, status, requested_routes, created_at, completed_at, error_reason)`
- `snapshots(id, run_id, app_id, route, device, theme, status, object_key, width, height, hash, created_at, failure_reason)`
- `ai_runs(id, app_id, actor, provider, model, status, input_hash, output_json, token_usage_json, created_at, completed_at, error_reason)` — prompts are not stored by default; provider keys live only in owner-level Worker secrets.
- `exports(id, app_id, actor, status, object_key, created_at, expires_at, error_reason)`

## Query and tenancy rules

- Every events/rollups/meta/snapshots/AI/exports query includes `app_id` in its `WHERE` clause.
- Dynamic identifiers are chosen only from server-controlled allowlists; user input is always bound as a parameter.
- Dashboard loaders accept an app slug/id, resolve it, verify owner authorization, then pass the resolved internal `app_id` through the call stack.
- Cross-app aggregates are allowed only for the owner-level fleet overview and must be explicit `GROUP BY app_id` queries.
- Tests seed at least two apps with overlapping paths, session IDs, build labels, selectors, and event types, then assert zero leakage in every read model (including rollup read models).

## Dashboard scope for first release

1. Fleet overview listing apps, capture health, event volume, friction counts, and last event received.
2. App switcher with URL-addressable app selection.
3. Analytics dashboard per app: overview, pages, elements, journeys, devices, trends (including >30d rollup view), builds, friction/actionables.
4. Capture health and diagnostics: doctor probe status, ingest failures, stale capture, missing builds, key status, alert-webhook status.
5. App administration: create/edit app, allowed origins, sampling, retention, enable/disable capture.
6. Key administration: create, rotate, revoke keys; plaintext shown once.
7. Privacy operations: export app data, delete app data, change retention, inspect audit log.
8. Design/snapshot interface using the existing self-hosted shots service (`service/` on Vercel) via the `jobs` Queue, explicitly enabled per app.
9. AI settings/review interface via the `jobs` Queue, disabled until configured and explicitly enabled per app.
10. GitHub issue filing, disabled unless configured per app/global settings.

## Dashboard/admin API surface

All dashboard APIs are same-origin JSON route handlers, require validated Cloudflare Access identity plus `OWNER_EMAILS` authorization, and require `X-Polishd-Request: 1` for mutations. Capability map:

- `GET /api/apps` — fleet overview;
- `POST /api/apps` — create app;
- `GET /api/apps/:appId` — app detail and capture health;
- `PATCH /api/apps/:appId` — update name/origins/sampling/retention/enabled state;
- `POST /api/apps/:appId/keys` — create ingest key, plaintext returned once;
- `POST /api/apps/:appId/keys/:keyId/revoke` — revoke a key;
- `POST /api/apps/:appId/keys/:keyId/rotate` — atomic replacement workflow;
- `GET /api/apps/:appId/analytics/*` — tenant-scoped read models (raw ≤30d + rollups >30d);
- `POST /api/apps/:appId/export` — create an export job;
- `GET /api/apps/:appId/export/:exportId` — export status and owner-authenticated download;
- `POST /api/apps/:appId/delete` — two-phase app deletion (`confirmSlug` required);
- `POST /api/apps/:appId/snapshots` & `GET /api/apps/:appId/snapshots/:runId` — enqueue & poll snapshot runs;
- `GET /api/apps/:appId/snapshots/images/:snapshotId` — owner-authenticated image proxy from private R2;
- `POST /api/apps/:appId/ai/runs` & `GET /api/apps/:appId/ai/runs/:runId` — enqueue & poll AI review runs;
- `POST /api/apps/:appId/github/issues` — explicitly enabled issue filing.

Admin mutations write audit entries in the same `db.batch()` as the state change. Audit failure means the mutation fails.

## External feature policy

### Snapshots (`jobs` Queue + Vercel `service/`)

- Snapshot service URL (`SHOTS_SERVICE_URL`) and shared bearer secret (`SHOTS_SERVICE_SECRET`) are configured centrally on the **dashboard Worker only**.
- `service/` on Vercel must require `Authorization: Bearer <SHOTS_SERVICE_SECRET>` before hub use (Cloudflare Service Bindings cannot target Vercel). When authenticated, `service/` accepts the target origin explicitly and still enforces public-DNS / non-private-IP / no-off-origin-redirect checks.
- Only registered public app origins may be captured.
- `POST /api/apps/:appId/snapshots` inserts a `queued` row in `snapshot_runs`, pushes `{ kind: "snapshot", runId, appId, ... }` to `polishd-hub-jobs`, and returns `202 { runId }`.
- The `jobs` Queue consumer runs in its own Worker invocation (avoiding `ctx.waitUntil()`'s 30s cutoff against `service/`'s 55s timeout), fetches shots one route/batch at a time to stay well within Worker 128 MB memory, writes WebP images to private R2 under opaque keys, and updates D1 status.
- Images are deleted by app deletion/retention jobs.

### AI (`jobs` Queue)

- Disabled by default.
- Provider and model are explicit per app or owner-level settings.
- Keys live in owner-level Worker secrets on the **dashboard Worker only**, never plaintext D1.
- Runs execute via the same `polishd-hub-jobs` Queue so slow LLM responses don't hit client timeouts or `ctx.waitUntil()` limits.
- Every AI run records app, actor, provider/model, input hash, token/cost metadata if available, and output status in `ai_runs` and `audit_log`.
- Prompt construction treats page/event content as untrusted data and never embeds secrets or raw security logs.

### GitHub

- Disabled by default.
- Tokens are Worker secrets on the **dashboard Worker only**.
- Repository targets are validated against owner-controlled app/global allowlist configuration.

## Rate limiting and abuse resistance

- Ingest body size is strictly bounded before parsing at **256 KiB** (both in the host-app hub forwarder and in `/v1/ingest`).
- Rate limits are enforced at the ingest Worker using Cloudflare's native **Workers Rate Limiting bindings** (`ratelimits` in `wrangler.ingest.jsonc`, $0 included) — **no Durable Objects**:
  - `KEY_LIMITER`: 240 valid batches / 60s per key prefix/id;
  - `IP_LIMITER`: 600 requests / 60s per HMAC-SHA256 IP hash;
  - `AUTH_FAIL_LIMITER`: 30 invalid-auth attempts / 60s per HMAC-SHA256 IP hash.
- Optional Cloudflare WAF Rate Limiting rule on `ingest.polishd.maroof.sh` provides edge-level flood protection before Worker invocation.
- Note: Workers Rate Limiting is approximate per Cloudflare location (colo), which is the right cost/simplicity tradeoff for a private internal ingest endpoint.
- Malformed, unknown-key, and revoked-key attempts are counted in `security_events` without storing raw payloads (also rate-limited so an invalid-auth flood cannot spam D1).
- Admin APIs are behind Access plus JWT validation, `OWNER_EMAILS`, and `X-Polishd-Request: 1` CSRF protection.

## Retention, export, deletion, and recovery

### Retention

A daily scheduled Worker cron (on the `ingest` Worker) runs in order:

1. Idempotently rebuilds `daily_page_rollups` and `daily_type_rollups` for completed UTC days before deleting raw rows.
2. Deletes expired raw `events` in bounded batches (`DELETE FROM events WHERE id IN (SELECT id FROM events WHERE app_id = ? AND received_at < ? LIMIT 1000)` in a loop) per each app's `retention_days`.
3. Deletes expired `ingest_batches` metadata (e.g. >30 days or `retention_days + 7`), expired `audit_log` / `security_events` (>12 months), expired `daily_*_rollups` (>13 months), and expired snapshot/export R2 objects + metadata.
4. Emits structured counts and alerts on failure.

### Export

Owner-triggered app export writes app configuration (excluding plaintext secrets), events/rollups for the selected period, snapshot metadata, and audit entries to private R2 and serves them only through an owner-authenticated dashboard API download endpoint. Export generation is audited.

### Deletion

Deleting an app is two-phase (requires `confirmSlug` matching the app's slug):

1. Disable ingest immediately and revoke all ingest keys in one atomic `db.batch()` with an audit row.
2. Delete `events`, `ingest_batches`, `daily_*_rollups`, `app_meta`, `snapshots`, `snapshot_runs`, `ai_runs`, `exports`, `ingest_keys`, and all R2 objects for that app in bounded batches. Minimal `audit_log` tombstone rows remain for the 12-month audit retention window with no event payloads or secrets.

### Recovery

- **D1 Time Travel** (30-day point-in-time recovery, included on Workers Paid at $0) is the primary recovery mechanism for accidental deletes or bad migrations.
- **Daily scheduled backup job** exports critical control-plane tables (`apps`, `ingest_keys` metadata without plaintext, `app_meta`, `daily_*_rollups`, `audit_log`) as versioned JSONL artifacts to private R2. Restoration is rehearsed on staging before launch.
- **`jobs` Queue DLQ** captures failed snapshot/AI jobs for inspection and replay.
- D1 migrations are versioned and tested against staging before production.

## Observability

- Workers Logs and Traces enabled with explicit `head_sampling_rate` (`0.1` on `ingest` Worker, `1.0` on `dashboard` Worker and errors) to stay at $0 under Cloudflare Observability pricing.
- Structured JSON logs include request id, app id where authenticated, route, status class, latency, and error class.
- Dashboard operational page shows capture health per app (including last `doctor_probe`, last event, error counts).
- If `ALERT_WEBHOOK_URL` is configured, critical failures post a redacted JSON alert; when absent, capture health shows an explicit operational warning:
  - ingest 5xx rate;
  - unauthorized/revoked key spikes;
  - D1 query/write failures;
  - retention/rollup/backup cron failures;
  - `jobs` Queue DLQ / snapshot / AI external failures.
- Logs never contain raw event payloads, plaintext keys, auth headers, cookies, AI provider keys, or GitHub tokens.

## Threat model and required controls

| Threat | Required control |
|---|---|
| Browser floods endpoint | 256 KiB body cap, 200-event batch cap, Workers Rate Limiting bindings + WAF |
| Browser forges tenant/session/build | tenant derived only from key; session/build sanitized; payload tenant fields ignored |
| Ingest key leaks | hashed storage, prefix ID, instant revocation without host redeploy, `security_events` |
| Isolate reuse leaks tenant state | no mutable module-level request state; pass context explicitly; tests/static review |
| Dashboard bypass | Cloudflare Access + independent JWT validation + `OWNER_EMAILS` allowlist |
| Secret blast radius | `ingest` Worker has zero Access/AI/GitHub/Snapshot secrets bound |
| SQL injection | prepared statements/bound params; identifier allowlists; injection tests |
| Cross-app data leak | tenant-first schema; static `app_id` guard; overlapping multi-app tests (raw + rollups) |
| Duplicate batch delivery | atomic `db.batch()` with `PRIMARY KEY (app_id, batch_id)` returning exact `200` duplicate |
| Malicious path/query leaks tokens | strip query/fragment by default; redaction tests |
| Snapshot SSRF | registered origins only, `SHOTS_SERVICE_SECRET`, no off-origin redirects, private IP block |
| AI prompt/content exfiltration | external AI opt-in, no secrets in prompts, audit, output handling |
| GitHub token abuse | secret storage, repo allowlist, audit, disabled default |
| Retention failure creates unbounded growth | daily cron with bounded-batch deletes, rollup-first order, alerts |
| D1 corruption/loss | staging-tested migrations, D1 Time Travel, daily R2 control-plane backup + restore rehearsal |

## Verification strategy

1. **Unit tests** for protocol validation, sanitization, key hashing, deterministic sampling, tenant resolution, redaction, retention calculations, rollup correctness.
2. **Worker runtime tests** (`@cloudflare/vitest-pool-workers`) for D1 (including 200-event `db.batch()` under the 100-param limit), Workers Rate Limiting, `jobs` Queue, R2, cron, and Web Crypto.
3. **Contract tests** for package-to-hub protocol compatibility (`/v1/ingest` and `/v1/probe`).
4. **Tenant isolation tests** with overlapping multi-app fixtures for every raw and rollup read model and every mutation.
5. **Security tests** for forged tenant fields, revoked keys, expired/wrong-aud/unsigned Access JWTs, SQL injection strings, >256 KiB payloads, duplicate batch IDs, off-origin snapshots, secret isolation between workers, and redaction.
6. **Load tests** at the stated scale envelope (20 batches/sec burst, 200-event batches) against staging D1, measuring ingest p95 latency, D1 write duration, dashboard query time, and storage growth.
7. **Browser E2E** for one real test app: browser → app proxy → hub ingest → D1 → dashboard; Access denial and owner success recorded.
8. **Rollback/rehearsal tests** for disabling hub mode, revoking a key, rerunning rollups/retention idempotently, and restoring a backup on staging.

## Rollout plan

1. Build and test `hub/` locally and on a staging Cloudflare deployment.
2. Publish a minor version of `@slothwrk/polishd` with protocol v1 hub proxy + probe support, preserving embedded behavior.
3. Register a synthetic test app and run contract/load/security tests against staging.
4. Migrate one low-risk app first, using server-side secrets and `POLISHD_MODE=hub`.
5. Verify for at least one day: ingest success, `doctor --url` probe pass, no host-app regression, no cross-app rows, rollup/retention cron success, and $0 overage in Cloudflare billing metrics.
6. Migrate Spen second (optionally using a Service Binding or HTTPS URL).
7. Migrate remaining apps one at a time.

## Operational configuration

Required Cloudflare resources:

- one shared production D1 database + one staging D1 database;
- one private R2 bucket (production) + one staging R2 bucket (snapshots, exports, daily backups);
- one small `jobs` Queue (`polishd-hub-jobs` + DLQ) for snapshots and AI runs;
- `ingest` Worker (`wrangler.ingest.jsonc`: D1, R2, `ratelimits`, cron);
- `dashboard` Worker (`wrangler.dashboard.jsonc`: D1, R2, `jobs` Queue producer+consumer, Static Assets);
- Cloudflare Access application and owner policy for `polishd.maroof.sh`;
- DNS for `polishd.maroof.sh` and `ingest.polishd.maroof.sh`.

Required secrets (managed via Wrangler/GitHub Secrets, never committed):

- **Ingest Worker:** `IP_HASH_PEPPER`, optional `ALERT_WEBHOOK_URL`.
- **Dashboard Worker:** `ACCESS_TEAM_DOMAIN`, `ACCESS_AUDIENCE`, `OWNER_EMAILS`, optional `ALERT_WEBHOOK_URL`, opt-in `SHOTS_SERVICE_URL` + `SHOTS_SERVICE_SECRET`, opt-in AI provider key(s), opt-in GitHub token.
- **Host apps:** `POLISHD_HUB_INGEST_KEY` (per-app Worker secret).

## Launch acceptance criteria

Ready for private production use only when all are true:

- all unit/runtime/contract/security tests pass;
- tenant isolation test suite passes across all raw and rollup read models;
- 200-event batch insert passes on real D1 (respecting 100-param limit);
- load test meets 20 batches/sec burst on staging D1 within $0 overage allowances;
- browser E2E recording proves end-to-end capture and dashboard rendering;
- Access denial and owner success are verified;
- `doctor --url` probe works in hub mode;
- key rotation and revocation work without host redeploy;
- duplicate batch delivery returns `200` and does not duplicate stored events;
- query strings, sensitive input values, raw IPs, and full user agents are absent from stored fixtures;
- daily rollups and bounded-batch retention run idempotently in staging, and >30d rollup queries return expected trends;
- snapshot capture via `jobs` Queue + `SHOTS_SERVICE_SECRET` works end-to-end;
- export, deletion, and backup restore rehearsal pass on staging;
- `ingest` Worker has zero Access/AI/GitHub/Snapshot secrets bound;
- no plaintext secrets appear in repo, D1 fixtures, logs, or dashboard responses;
- host app still works when the hub is unreachable;
- final adversarial review has no unresolved high-severity findings.
