import { Hono } from "hono";
import { registerIngestRoutes, type IngestRuntimeEnv } from "./ingest-routes";

const app = new Hono<{ Bindings: IngestRuntimeEnv }>();

app.get("/health", (c) => c.json({ ok: true, service: "polishd-hub-ingest" }));

registerIngestRoutes(app);

export default {
  fetch: app.fetch,
} satisfies ExportedHandler<IngestRuntimeEnv>;
