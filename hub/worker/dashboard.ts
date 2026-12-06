import { Hono } from "hono";
import type { VerifyAccessOptions } from "../shared/access-jwt";
import { requireMutationHeaders, requireOwner } from "../shared/api-security";
import type { DashboardAppEnv, DashboardRuntimeEnv } from "./dashboard-types";
import { handleJobsQueueBatch, type HubJobMessage } from "./jobs-consumer";
import { registerAdminAppRoutes } from "./routes/admin-apps";
import { registerAdminKeyRoutes } from "./routes/admin-keys";
import { registerAiRoutes } from "./routes/ai";
import { registerAnalyticsRoutes } from "./routes/analytics";
import { registerGithubRoutes } from "./routes/github";
import { registerPrivacyRoutes } from "./routes/privacy";
import { registerSnapshotRoutes } from "./routes/snapshots";

export function createDashboardApp(authOpts?: VerifyAccessOptions): Hono<DashboardAppEnv> {
  const app = new Hono<DashboardAppEnv>();

  app.get("/health", (c) => c.json({ ok: true, service: "polishd-hub-dashboard" }));

  app.use("/api/*", async (c, next) => {
    const auth = await requireOwner(c.req.raw, c.env, authOpts);
    if (auth instanceof Response) return auth;

    const csrfErr = requireMutationHeaders(c.req.raw);
    if (csrfErr) return csrfErr;

    c.set("actor", auth);
    await next();
  });

  registerAdminAppRoutes(app);
  registerAdminKeyRoutes(app);
  registerAnalyticsRoutes(app);
  registerPrivacyRoutes(app);
  registerSnapshotRoutes(app);
  registerAiRoutes(app);
  registerGithubRoutes(app);

  return app;
}

const defaultApp = createDashboardApp();

export default {
  fetch: defaultApp.fetch,
  async queue(batch, env) {
    await handleJobsQueueBatch(batch as MessageBatch<HubJobMessage>, env);
  },
} satisfies ExportedHandler<DashboardRuntimeEnv>;
