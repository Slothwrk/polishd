import type { Hono } from "hono";
import { buildAuditStatement } from "../../shared/audit";
import { generateIngestKey } from "../../shared/keys";
import { createAppsRepo } from "../../shared/repositories/apps";
import { createKeysRepo, type IngestKeyRecord } from "../../shared/repositories/keys";
import type { DashboardAppEnv } from "../dashboard-types";

function sanitizeKeyForResponse(k: IngestKeyRecord) {
  return {
    id: k.id,
    appId: k.appId,
    prefix: k.prefix,
    createdAt: k.createdAt,
    rotatedAt: k.rotatedAt,
    revokedAt: k.revokedAt,
    lastUsedAt: k.lastUsedAt,
    active: k.revokedAt === null,
  };
}

export function registerAdminKeyRoutes(app: Hono<DashboardAppEnv>): void {
  app.get("/api/apps/:appId/keys", async (c) => {
    const appId = c.req.param("appId");
    const appsRepo = createAppsRepo(c.env.DB);
    if (!(await appsRepo.getById(appId))) {
      return c.json({ ok: false, reason: "not_found" }, 404);
    }
    const keysRepo = createKeysRepo(c.env.DB);
    const keys = await keysRepo.listByApp(appId);
    return c.json({ ok: true, keys: keys.map(sanitizeKeyForResponse) });
  });

  app.post("/api/apps/:appId/keys", async (c) => {
    const appId = c.req.param("appId");
    const appsRepo = createAppsRepo(c.env.DB);
    if (!(await appsRepo.getById(appId))) {
      return c.json({ ok: false, reason: "not_found" }, 404);
    }

    const gen = await generateIngestKey();
    const id = `key_${crypto.randomUUID().replace(/-/g, "")}`;
    const now = Date.now();
    const actor = c.get("actor");

    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO ingest_keys (id, app_id, prefix, secret_hash, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).bind(id, appId, gen.prefix, gen.sha256Hex, now),
      buildAuditStatement(c.env.DB, {
        actor: actor.email,
        action: "key.create",
        appId,
        targetType: "ingest_key",
        targetId: id,
        meta: { prefix: gen.prefix },
        createdAt: now,
      }),
    ]);

    return c.json(
      {
        ok: true,
        key: {
          id,
          appId,
          prefix: gen.prefix,
          createdAt: now,
          rotatedAt: null,
          revokedAt: null,
          lastUsedAt: null,
          active: true,
        },
        plaintext: gen.plaintext,
      },
      201,
    );
  });

  app.post("/api/apps/:appId/keys/:keyId/revoke", async (c) => {
    const appId = c.req.param("appId");
    const keyId = c.req.param("keyId");
    const existing = await c.env.DB.prepare(
      `SELECT id, prefix FROM ingest_keys WHERE id = ? AND app_id = ? AND revoked_at IS NULL`,
    )
      .bind(keyId, appId)
      .first<{ id: string; prefix: string }>();
    if (!existing) {
      return c.json({ ok: false, reason: "not_found" }, 404);
    }

    const now = Date.now();
    const actor = c.get("actor");
    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE ingest_keys SET revoked_at = ? WHERE id = ? AND app_id = ? AND revoked_at IS NULL`,
      ).bind(now, keyId, appId),
      buildAuditStatement(c.env.DB, {
        actor: actor.email,
        action: "key.revoke",
        appId,
        targetType: "ingest_key",
        targetId: keyId,
        meta: { prefix: existing.prefix },
        createdAt: now,
      }),
    ]);

    return c.json({ ok: true });
  });

  app.post("/api/apps/:appId/keys/:keyId/rotate", async (c) => {
    const appId = c.req.param("appId");
    const keyId = c.req.param("keyId");
    const existing = await c.env.DB.prepare(
      `SELECT id, prefix FROM ingest_keys WHERE id = ? AND app_id = ? AND revoked_at IS NULL`,
    )
      .bind(keyId, appId)
      .first<{ id: string; prefix: string }>();
    if (!existing) {
      return c.json({ ok: false, reason: "not_found" }, 404);
    }

    const gen = await generateIngestKey();
    const newId = `key_${crypto.randomUUID().replace(/-/g, "")}`;
    const now = Date.now();
    const actor = c.get("actor");

    // Atomic single-transaction swap: inserts the replacement only if the old key is still active,
    // then revokes the old key. If the batch fails, neither statement commits.
    const [, revokeRes] = await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO ingest_keys (id, app_id, prefix, secret_hash, created_at)
         SELECT ?, ?, ?, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM ingest_keys WHERE id = ? AND app_id = ? AND revoked_at IS NULL
         )`,
      ).bind(newId, appId, gen.prefix, gen.sha256Hex, now, keyId, appId),
      c.env.DB.prepare(
        `UPDATE ingest_keys SET rotated_at = ?, revoked_at = ? WHERE id = ? AND app_id = ? AND revoked_at IS NULL`,
      ).bind(now, now, keyId, appId),
    ]);
    if ((revokeRes?.meta?.changes ?? 0) === 0) {
      return c.json({ ok: false, reason: "already_rotated_or_revoked" }, 409);
    }

    await buildAuditStatement(c.env.DB, {
      actor: actor.email,
      action: "key.rotate",
      appId,
      targetType: "ingest_key",
      targetId: newId,
      meta: { oldKeyId: keyId, oldPrefix: existing.prefix, newPrefix: gen.prefix },
      createdAt: now,
    }).run();

    return c.json(
      {
        ok: true,
        key: {
          id: newId,
          appId,
          prefix: gen.prefix,
          createdAt: now,
          rotatedAt: null,
          revokedAt: null,
          lastUsedAt: null,
          active: true,
        },
        plaintext: gen.plaintext,
        rotatedFromKeyId: keyId,
      },
      201,
    );
  });
}
