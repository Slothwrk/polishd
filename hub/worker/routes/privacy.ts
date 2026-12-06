import type { Hono } from "hono";
import { z } from "zod";
import { deleteAppData } from "../../shared/deletion";
import { createAppExport } from "../../shared/export";
import { createAppsRepo } from "../../shared/repositories/apps";
import type { DashboardAppEnv } from "../dashboard-types";

const deleteSchema = z.object({
  confirmSlug: z.string().min(1),
});

export function registerPrivacyRoutes(app: Hono<DashboardAppEnv>): void {
  app.post("/api/apps/:appId/exports", async (c) => {
    const appId = c.req.param("appId");
    const appsRepo = createAppsRepo(c.env.DB);
    const existing = await appsRepo.getById(appId);
    if (!existing) return c.json({ ok: false, reason: "not_found" }, 404);

    const actor = c.get("actor");
    const result = await createAppExport(c.env, appId, actor.email);
    return c.json({ ok: true, exportId: result.exportId }, 201);
  });

  app.get("/api/apps/:appId/exports/:exportId/download", async (c) => {
    const appId = c.req.param("appId");
    const exportId = c.req.param("exportId");
    const row = await c.env.DB.prepare(
      `SELECT id, object_key, expires_at FROM exports WHERE id = ? AND app_id = ?`,
    )
      .bind(exportId, appId)
      .first<{ id: string; object_key: string | null; expires_at: number | null }>();
    if (!row || !row.object_key) {
      return c.json({ ok: false, reason: "not_found" }, 404);
    }
    if (row.expires_at !== null && Date.now() > row.expires_at) {
      return c.json({ ok: false, reason: "export_expired" }, 410);
    }

    const obj = await c.env.BUCKET.get(row.object_key);
    if (!obj) {
      return c.json({ ok: false, reason: "not_found" }, 404);
    }

    return new Response(obj.body, {
      status: 200,
      headers: {
        "content-type": "application/x-ndjson; charset=utf-8",
        "content-disposition": `attachment; filename="${exportId}.jsonl"`,
        "cache-control": "no-store",
      },
    });
  });

  app.post("/api/apps/:appId/delete", async (c) => {
    const appId = c.req.param("appId");
    const appsRepo = createAppsRepo(c.env.DB);
    const existing = await appsRepo.getById(appId);
    if (!existing) return c.json({ ok: false, reason: "not_found" }, 404);

    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ ok: false, reason: "bad_json" }, 400);
    }
    const parsed = deleteSchema.safeParse(raw);
    if (!parsed.success || parsed.data.confirmSlug !== existing.slug) {
      return c.json({ ok: false, reason: "slug_confirmation_mismatch" }, 400);
    }

    const actor = c.get("actor");
    await deleteAppData(c.env, appId, actor.email);
    return c.json({ ok: true });
  });
}
