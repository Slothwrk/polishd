import { Hono } from "hono";
import { registerIngestRoutes, type IngestRuntimeEnv } from "./ingest-routes";
import { handleScheduled } from "./scheduled";

const app = new Hono<{ Bindings: IngestRuntimeEnv }>();

app.get("/health", (c) => c.json({ ok: true, service: "polishd-hub-ingest" }));

registerIngestRoutes(app);

export default {
  fetch: app.fetch,
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(handleScheduled(env));
  },
} satisfies ExportedHandler<IngestRuntimeEnv>;
