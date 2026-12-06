import type { Context, Hono } from "hono";
import { readBoundedJson } from "../shared/body";
import { extractClientIp, hashIp } from "../shared/ip-hash";
import { hashIngestKey } from "../shared/keys";
import { HUB_MAX_BODY_BYTES, HUB_PROTOCOL_VERSION, parseHubBatch } from "../shared/protocol";
import { checkRateLimit } from "../shared/rate-limit";
import { createAppsRepo, type AppRecord } from "../shared/repositories/apps";
import { createEventsRepo } from "../shared/repositories/events";
import { createKeysRepo, type IngestKeyRecord } from "../shared/repositories/keys";
import { shouldSampleSession } from "../shared/sampling";

export interface IngestRuntimeEnv extends IngestEnv {
  IP_HASH_PEPPER?: string;
}

type IngestContext = Context<{ Bindings: IngestRuntimeEnv }>;

const BEARER_RE = /^Bearer\s+(plh_[0-9a-f]{64})$/;

let ephemeralPepper: string | null = null;
function resolveIpPepper(envPepper: string | undefined): string {
  const configured = envPepper?.trim();
  if (configured) return configured;
  if (!ephemeralPepper) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    let hex = "";
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i]!.toString(16).padStart(2, "0");
    }
    ephemeralPepper = hex;
  }
  return ephemeralPepper;
}

async function recordSecurityEvent(
  db: D1Database,
  kind: string,
  ipHash: string,
  appId: string | null,
  keyPrefix: string | null,
  reason: string,
  now: number,
): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO security_events (kind, app_id, key_prefix, reason, ip_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(kind, appId, keyPrefix, reason, ipHash, now)
      .run();
  } catch {
    // Non-fatal: security telemetry must not crash request handling.
  }
}

type AuthResult =
  | { ok: true; app: AppRecord; keyRow: IngestKeyRecord; ipHash: string }
  | { ok: false; response: Response };

async function authenticateIngestRequest(c: IngestContext, now: number): Promise<AuthResult> {
  const env = c.env;
  const ipHash = await hashIp(extractClientIp(c.req.raw), resolveIpPepper(env.IP_HASH_PEPPER));

  const ipAllowed = await checkRateLimit(env.IP_LIMITER, `ip:${ipHash}`);
  if (!ipAllowed) {
    return {
      ok: false,
      response: c.json({ ok: false, reason: "rate_limited" }, 429),
    };
  }

  const authHeader = c.req.header("authorization") ?? "";
  const match = BEARER_RE.exec(authHeader);
  if (!match) {
    const failAllowed = await checkRateLimit(env.AUTH_FAIL_LIMITER, `auth:${ipHash}`);
    if (failAllowed) {
      await recordSecurityEvent(
        env.DB,
        "ingest_auth_missing_or_malformed",
        ipHash,
        null,
        null,
        "missing_or_malformed_bearer",
        now,
      );
    }
    return {
      ok: false,
      response: c.json(
        { ok: false, reason: failAllowed ? "unauthorized" : "rate_limited" },
        failAllowed ? 401 : 429,
      ),
    };
  }

  const keyHash = await hashIngestKey(match[1]!);
  const keysRepo = createKeysRepo(env.DB);
  const keyRow = await keysRepo.findActiveByHash(keyHash);
  if (!keyRow) {
    const failAllowed = await checkRateLimit(env.AUTH_FAIL_LIMITER, `auth:${ipHash}`);
    if (failAllowed) {
      await recordSecurityEvent(
        env.DB,
        "ingest_auth_invalid_key",
        ipHash,
        null,
        match[1]!.slice(0, 12),
        "unknown_or_revoked_key",
        now,
      );
    }
    return {
      ok: false,
      response: c.json(
        { ok: false, reason: failAllowed ? "unauthorized" : "rate_limited" },
        failAllowed ? 401 : 429,
      ),
    };
  }

  const keyAllowed = await checkRateLimit(env.KEY_LIMITER, `key:${keyRow.id}`);
  if (!keyAllowed) {
    return {
      ok: false,
      response: c.json({ ok: false, reason: "rate_limited" }, 429),
    };
  }

  const appsRepo = createAppsRepo(env.DB);
  const app = await appsRepo.getById(keyRow.appId);
  if (!app || !app.enabled) {
    return {
      ok: false,
      response: c.json({ ok: false, reason: "app_disabled" }, 403),
    };
  }

  await keysRepo.touchLastUsed(keyRow.id, now, keyRow.lastUsedAt);
  return { ok: true, app, keyRow, ipHash };
}

export function registerIngestRoutes(app: Hono<{ Bindings: IngestRuntimeEnv }>): void {
  app.post("/v1/ingest", async (c) => {
    const now = Date.now();
    const auth = await authenticateIngestRequest(c, now);
    if (!auth.ok) return auth.response;

    if (c.req.header("x-polishd-protocol") !== String(HUB_PROTOCOL_VERSION)) {
      return c.json({ ok: false, reason: "bad_protocol" }, 400);
    }

    const contentType = c.req.header("content-type")?.toLowerCase() ?? "";
    if (!contentType.startsWith("application/json")) {
      return c.json({ ok: false, reason: "bad_content_type" }, 400);
    }

    const bodyRes = await readBoundedJson(c.req.raw, HUB_MAX_BODY_BYTES);
    if (!bodyRes.ok) {
      return c.json(
        { ok: false, reason: bodyRes.reason },
        bodyRes.reason === "too_large" ? 413 : 400,
      );
    }

    const parsed = parseHubBatch(bodyRes.value, now);
    if (!parsed.ok) {
      return c.json({ ok: false, reason: parsed.reason }, 400);
    }

    const { batch } = parsed;
    const eventsRepo = createEventsRepo(c.env.DB);

    const sampled = await shouldSampleSession(
      auth.app.id,
      batch.session_id,
      auth.app.captureSampleRate,
    );
    if (!sampled) {
      const sampledRes = await eventsRepo.recordSampledOutBatch({
        appId: auth.app.id,
        batchId: batch.batch_id,
        sessionId: batch.session_id,
        build: batch.build ?? null,
        receivedAt: now,
      });
      if (sampledRes === "duplicate") {
        return c.json({ ok: true, status: "duplicate", stored: 0 }, 200);
      }
      return c.json({ ok: true, status: "sampled_out", stored: 0 }, 202);
    }

    const result = await eventsRepo.ingestBatchAtomically({
      appId: auth.app.id,
      batchId: batch.batch_id,
      sessionId: batch.session_id,
      build: batch.build ?? null,
      receivedAt: now,
      events: batch.events,
    });

    if (result.status === "duplicate") {
      return c.json({ ok: true, status: "duplicate", stored: 0 }, 200);
    }
    return c.json({ ok: true, status: "accepted", stored: result.stored }, 202);
  });

  app.post("/v1/probe", async (c) => {
    const now = Date.now();
    const auth = await authenticateIngestRequest(c, now);
    if (!auth.ok) return auth.response;

    await c.env.DB.prepare(
      `INSERT INTO app_meta (app_id, key, value, updated_at)
       VALUES (?, 'doctor_probe', ?, ?)
       ON CONFLICT(app_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
      .bind(auth.app.id, String(now), now)
      .run();

    return c.json({ ok: true, status: "probe" }, 200);
  });
}
