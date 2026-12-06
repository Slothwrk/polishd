import type { Context, Hono } from "hono";
import { getBuilds } from "../../shared/analytics/builds";
import { getCaptureHealth } from "../../shared/analytics/capture-health";
import { getDeviceBreakdown } from "../../shared/analytics/devices";
import { getElementStats } from "../../shared/analytics/elements";
import type { TenantFilter } from "../../shared/analytics/filter";
import { getFriction } from "../../shared/analytics/friction";
import { getSessionJourneys } from "../../shared/analytics/journeys";
import { getOverview } from "../../shared/analytics/overview";
import { getPageStats } from "../../shared/analytics/pages";
import { getMetricTrends } from "../../shared/analytics/trends";
import { createAppsRepo, type AppRecord } from "../../shared/repositories/apps";
import type { DashboardAppEnv } from "../dashboard-types";

const RANGE_MS: Record<string, number> = {
  "7d": 7 * 86_400_000,
  "30d": 30 * 86_400_000,
  "90d": 90 * 86_400_000,
  "12m": 365 * 86_400_000,
};

type ResolvedQuery =
  | { ok: true; app: AppRecord; filter: TenantFilter; limit: number }
  | { ok: false; response: Response };

async function resolveAnalyticsQuery(c: Context<DashboardAppEnv>): Promise<ResolvedQuery> {
  const appId = c.req.param("appId") ?? "";
  const appsRepo = createAppsRepo(c.env.DB);
  const app = await appsRepo.getById(appId);
  if (!app) {
    return { ok: false, response: c.json({ ok: false, reason: "not_found" }, 404) };
  }

  const rangeParam = c.req.query("range") ?? "30d";
  const rangeMs = RANGE_MS[rangeParam];
  if (!rangeMs) {
    return {
      ok: false,
      response: c.json({ ok: false, reason: "invalid_range", allowed: Object.keys(RANGE_MS) }, 400),
    };
  }

  const buildParam = c.req.query("build")?.trim() || null;
  if (buildParam && buildParam.length > 64) {
    return { ok: false, response: c.json({ ok: false, reason: "invalid_build" }, 400) };
  }

  const rawLimit = c.req.query("limit");
  let limit = 50;
  if (rawLimit !== undefined) {
    const parsed = Number(rawLimit);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) {
      return { ok: false, response: c.json({ ok: false, reason: "invalid_limit" }, 400) };
    }
    limit = parsed;
  }

  return {
    ok: true,
    app,
    filter: {
      appId: app.id,
      since: Date.now() - rangeMs,
      build: buildParam,
      retentionDays: app.retentionDays,
    },
    limit,
  };
}

export function registerAnalyticsRoutes(app: Hono<DashboardAppEnv>): void {
  app.all("/api/apps/:appId/analytics/*", async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      return c.json({ ok: false, reason: "method_not_allowed" }, 405);
    }
    await next();
  });

  app.get("/api/apps/:appId/analytics/overview", async (c) => {
    const q = await resolveAnalyticsQuery(c);
    if (!q.ok) return q.response;
    const overview = await getOverview(c.env.DB, q.filter);
    return c.json({ ok: true, overview });
  });

  app.get("/api/apps/:appId/analytics/pages", async (c) => {
    const q = await resolveAnalyticsQuery(c);
    if (!q.ok) return q.response;
    const result = await getPageStats(c.env.DB, q.filter, q.limit);
    return c.json({ ok: true, ...result });
  });

  app.get("/api/apps/:appId/analytics/trends", async (c) => {
    const q = await resolveAnalyticsQuery(c);
    if (!q.ok) return q.response;
    const trends = await getMetricTrends(c.env.DB, q.filter);
    return c.json({ ok: true, trends });
  });

  app.get("/api/apps/:appId/analytics/journeys", async (c) => {
    const q = await resolveAnalyticsQuery(c);
    if (!q.ok) return q.response;
    const journeys = await getSessionJourneys(c.env.DB, q.filter, q.limit);
    return c.json({ ok: true, journeys });
  });

  app.get("/api/apps/:appId/analytics/elements", async (c) => {
    const q = await resolveAnalyticsQuery(c);
    if (!q.ok) return q.response;
    const elements = await getElementStats(c.env.DB, q.filter, q.limit);
    return c.json({ ok: true, elements });
  });

  app.get("/api/apps/:appId/analytics/devices", async (c) => {
    const q = await resolveAnalyticsQuery(c);
    if (!q.ok) return q.response;
    const devices = await getDeviceBreakdown(c.env.DB, q.filter);
    return c.json({ ok: true, devices });
  });

  app.get("/api/apps/:appId/analytics/builds", async (c) => {
    const q = await resolveAnalyticsQuery(c);
    if (!q.ok) return q.response;
    const builds = await getBuilds(c.env.DB, q.filter, q.limit);
    return c.json({ ok: true, builds });
  });

  app.get("/api/apps/:appId/analytics/friction", async (c) => {
    const q = await resolveAnalyticsQuery(c);
    if (!q.ok) return q.response;
    const friction = await getFriction(c.env.DB, q.filter);
    return c.json({ ok: true, friction });
  });

  app.get("/api/apps/:appId/analytics/health", async (c) => {
    const q = await resolveAnalyticsQuery(c);
    if (!q.ok) return q.response;
    const health = await getCaptureHealth(c.env.DB, q.app.id, {
      alertWebhookConfigured: Boolean(c.env.ALERT_WEBHOOK_URL?.trim()),
    });
    return c.json({ ok: true, health });
  });
}
