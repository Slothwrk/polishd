import { Hono } from "hono";

const app = new Hono<{ Bindings: DashboardEnv }>();

app.get("/health", (c) => c.json({ ok: true, service: "polishd-hub-dashboard" }));

export default {
  fetch: app.fetch,
} satisfies ExportedHandler<DashboardEnv>;
