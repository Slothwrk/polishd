import type { Hono } from "hono";
import { z } from "zod";
import { fileGithubIssue, GithubIntegrationError } from "../../shared/github";
import type { DashboardAppEnv } from "../dashboard-types";

const githubIssueSchema = z.object({
  repo: z.string().min(3),
  title: z.string().min(1).max(200),
  body: z.string().min(1).max(10000),
  labels: z.array(z.string().min(1)).max(5).optional(),
});

export function registerGithubRoutes(app: Hono<DashboardAppEnv>): void {
  app.post("/api/apps/:appId/github/issues", async (c) => {
    const appId = c.req.param("appId");
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ ok: false, reason: "bad_json" }, 400);
    }

    const parsed = githubIssueSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ ok: false, reason: "validation_error" }, 400);
    }

    try {
      const actor = c.get("actor");
      const result = await fileGithubIssue(c.env, appId, actor.email, parsed.data);
      return c.json({ ok: true, ...result }, 201);
    } catch (err) {
      if (err instanceof GithubIntegrationError) {
        return c.json({ ok: false, reason: err.reason }, err.status as 400 | 403 | 404 | 502);
      }
      throw err;
    }
  });
}
