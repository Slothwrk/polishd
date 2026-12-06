import type { Hono } from "hono";
import { z } from "zod";
import { AiRequestError, getAiRun, runAiReview } from "../../shared/ai";
import type { DashboardAppEnv } from "../dashboard-types";

const aiReviewSchema = z.object({
  scope: z.enum(["7d", "30d"]).optional(),
});

export function registerAiRoutes(app: Hono<DashboardAppEnv>): void {
  app.post("/api/apps/:appId/ai", async (c) => {
    const appId = c.req.param("appId");
    let raw: unknown = {};
    try {
      const text = await c.req.text();
      if (text.trim()) raw = JSON.parse(text);
    } catch {
      return c.json({ ok: false, reason: "bad_json" }, 400);
    }

    const parsed = aiReviewSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, reason: "validation_error" }, 400);
    }

    try {
      const actor = c.get("actor");
      const result = await runAiReview(c.env, appId, actor.email, parsed.data);
      return c.json({ ok: true, runId: result.runId }, 202);
    } catch (err) {
      if (err instanceof AiRequestError) {
        return c.json({ ok: false, reason: err.reason }, err.status as 400 | 403 | 404);
      }
      throw err;
    }
  });

  app.get("/api/apps/:appId/ai/:runId", async (c) => {
    const appId = c.req.param("appId");
    const runId = c.req.param("runId");
    const run = await getAiRun(c.env, appId, runId);
    if (!run) return c.json({ ok: false, reason: "not_found" }, 404);
    return c.json({ ok: true, run });
  });
}
