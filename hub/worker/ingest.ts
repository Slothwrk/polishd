import { Hono } from "hono";

const app = new Hono<{ Bindings: IngestEnv }>();

app.get("/health", (c) => c.json({ ok: true, service: "polishd-hub-ingest" }));

export default {
  fetch: app.fetch,
} satisfies ExportedHandler<IngestEnv>;
