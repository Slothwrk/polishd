import type { Hono } from "hono";
import { z } from "zod";
import { buildAuditStatement } from "../../shared/audit";
import { isUniqueConstraintError } from "../../shared/db";
import { createAppsRepo } from "../../shared/repositories/apps";
import type { DashboardAppEnv } from "../dashboard-types";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,48}$/;

function parseHttpsOrigin(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.pathname !== "/" && url.pathname !== "") return null;
  if (url.search || url.hash) return null;
  return url.origin;
}

const originSchema = z
  .string()
  .transform((s) => parseHttpsOrigin(s))
  .refine((v): v is string => v !== null, "Origin must be a valid https:// origin");

const createAppSchema = z.object({
  slug: z.string().regex(SLUG_RE, "Slug must match [a-z0-9][a-z0-9-]{1,48}"),
  name: z.string().trim().min(1).max(80),
  origins: z.array(originSchema).min(1).max(10),
  retentionDays: z.number().int().min(7).max(365).optional(),
  captureSampleRate: z.number().min(0).max(1).optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
});

const updateAppSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  origins: z.array(originSchema).min(1).max(10).optional(),
  retentionDays: z.number().int().min(7).max(365).optional(),
  captureSampleRate: z.number().min(0).max(1).optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
});

export function registerAdminAppRoutes(app: Hono<DashboardAppEnv>): void {
  app.get("/api/apps", async (c) => {
    const repo = createAppsRepo(c.env.DB);
    const apps = await repo.list();
    return c.json({ ok: true, apps });
  });

  app.post("/api/apps", async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ ok: false, reason: "bad_json" }, 400);
    }
    const parsed = createAppSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, reason: "validation_error", issues: parsed.error.issues }, 400);
    }

    const input = parsed.data;
    const now = Date.now();
    const id = `app_${crypto.randomUUID().replace(/-/g, "")}`;
    const retentionDays = input.retentionDays ?? 30;
    const captureSampleRate = input.captureSampleRate ?? 1;
    const settings = input.settings ?? {};
    const actor = c.get("actor");

    try {
      await c.env.DB.batch([
        c.env.DB.prepare(
          `INSERT INTO apps (id, slug, name, origins, enabled, retention_days, capture_sample_rate, settings, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
        ).bind(
          id,
          input.slug,
          input.name,
          JSON.stringify(input.origins),
          retentionDays,
          captureSampleRate,
          JSON.stringify(settings),
          now,
          now,
        ),
        buildAuditStatement(c.env.DB, {
          actor: actor.email,
          action: "app.create",
          appId: id,
          targetType: "app",
          targetId: id,
          meta: { slug: input.slug, origins: input.origins },
          createdAt: now,
        }),
      ]);
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        return c.json({ ok: false, reason: "slug_exists" }, 409);
      }
      throw err;
    }

    const repo = createAppsRepo(c.env.DB);
    const created = await repo.getById(id);
    return c.json({ ok: true, app: created }, 201);
  });

  app.get("/api/apps/:appId", async (c) => {
    const repo = createAppsRepo(c.env.DB);
    const record = await repo.getById(c.req.param("appId"));
    if (!record) return c.json({ ok: false, reason: "not_found" }, 404);
    return c.json({ ok: true, app: record });
  });

  app.patch("/api/apps/:appId", async (c) => {
    const appId = c.req.param("appId");
    const repo = createAppsRepo(c.env.DB);
    const existing = await repo.getById(appId);
    if (!existing) return c.json({ ok: false, reason: "not_found" }, 404);

    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ ok: false, reason: "bad_json" }, 400);
    }
    const parsed = updateAppSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, reason: "validation_error", issues: parsed.error.issues }, 400);
    }

    const patch = parsed.data;
    const now = Date.now();
    const nextName = patch.name ?? existing.name;
    const nextOrigins = patch.origins ?? existing.origins;
    const nextRetention = patch.retentionDays ?? existing.retentionDays;
    const nextSampleRate = patch.captureSampleRate ?? existing.captureSampleRate;
    const nextSettings = patch.settings ?? existing.settings;
    const actor = c.get("actor");

    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE apps
         SET name = ?, origins = ?, retention_days = ?, capture_sample_rate = ?, settings = ?, updated_at = ?
         WHERE id = ?`,
      ).bind(
        nextName,
        JSON.stringify(nextOrigins),
        nextRetention,
        nextSampleRate,
        JSON.stringify(nextSettings),
        now,
        appId,
      ),
      buildAuditStatement(c.env.DB, {
        actor: actor.email,
        action: "app.update",
        appId,
        targetType: "app",
        targetId: appId,
        meta: { fields: Object.keys(patch) },
        createdAt: now,
      }),
    ]);

    const updated = await repo.getById(appId);
    return c.json({ ok: true, app: updated });
  });

  app.post("/api/apps/:appId/disable", async (c) => {
    const appId = c.req.param("appId");
    const repo = createAppsRepo(c.env.DB);
    const existing = await repo.getById(appId);
    if (!existing) return c.json({ ok: false, reason: "not_found" }, 404);

    const now = Date.now();
    const actor = c.get("actor");
    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE apps SET enabled = 0, disabled_at = ?, updated_at = ? WHERE id = ?`,
      ).bind(now, now, appId),
      buildAuditStatement(c.env.DB, {
        actor: actor.email,
        action: "app.disable",
        appId,
        targetType: "app",
        targetId: appId,
        createdAt: now,
      }),
    ]);
    return c.json({ ok: true });
  });

  app.post("/api/apps/:appId/enable", async (c) => {
    const appId = c.req.param("appId");
    const repo = createAppsRepo(c.env.DB);
    const existing = await repo.getById(appId);
    if (!existing) return c.json({ ok: false, reason: "not_found" }, 404);

    const now = Date.now();
    const actor = c.get("actor");
    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE apps SET enabled = 1, disabled_at = NULL, updated_at = ? WHERE id = ?`,
      ).bind(now, appId),
      buildAuditStatement(c.env.DB, {
        actor: actor.email,
        action: "app.enable",
        appId,
        targetType: "app",
        targetId: appId,
        createdAt: now,
      }),
    ]);
    return c.json({ ok: true });
  });
}
