import type { Hono } from "hono";
import { z } from "zod";
import {
  getSnapshotRun,
  requestSnapshots,
  SnapshotRequestError,
} from "../../shared/snapshots";
import type { DashboardAppEnv } from "../dashboard-types";

const createSnapshotSchema = z.object({
  origin: z.string().min(1),
  routes: z.array(z.string().min(1)).min(1).max(10),
  devices: z.array(z.string().min(1)).max(3).optional(),
  themes: z.array(z.string().min(1)).max(2).optional(),
});

export function registerSnapshotRoutes(app: Hono<DashboardAppEnv>): void {
  app.post("/api/apps/:appId/snapshots", async (c) => {
    const appId = c.req.param("appId");
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ ok: false, reason: "bad_json" }, 400);
    }

    const parsed = createSnapshotSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, reason: "validation_error" }, 400);
    }

    try {
      const actor = c.get("actor");
      const result = await requestSnapshots(c.env, appId, actor.email, parsed.data);
      return c.json({ ok: true, runId: result.runId }, 202);
    } catch (err) {
      if (err instanceof SnapshotRequestError) {
        return c.json({ ok: false, reason: err.reason }, err.status as 400 | 403 | 404);
      }
      throw err;
    }
  });

  app.get("/api/apps/:appId/snapshots/:runId", async (c) => {
    const appId = c.req.param("appId");
    const runId = c.req.param("runId");
    const run = await getSnapshotRun(c.env, appId, runId);
    if (!run) return c.json({ ok: false, reason: "not_found" }, 404);
    return c.json({ ok: true, run });
  });

  app.get("/api/apps/:appId/snapshots/images/:snapshotId", async (c) => {
    const appId = c.req.param("appId");
    const snapshotId = c.req.param("snapshotId");
    const row = await c.env.DB.prepare(
      `SELECT object_key FROM snapshots WHERE id = ? AND app_id = ? AND status = 'completed'`,
    )
      .bind(snapshotId, appId)
      .first<{ object_key: string | null }>();
    if (!row?.object_key) {
      return c.json({ ok: false, reason: "not_found" }, 404);
    }

    const obj = await c.env.BUCKET.get(row.object_key);
    if (!obj) return c.json({ ok: false, reason: "not_found" }, 404);
    return new Response(obj.body, {
      status: 200,
      headers: {
        "content-type": "image/webp",
        "cache-control": "private, max-age=300",
      },
    });
  });
}
