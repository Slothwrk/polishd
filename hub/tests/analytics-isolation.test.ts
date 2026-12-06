import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { getBuilds } from "../shared/analytics/builds";
import buildsSrc from "../shared/analytics/builds.ts?raw";
import { getCaptureHealth } from "../shared/analytics/capture-health";
import captureHealthSrc from "../shared/analytics/capture-health.ts?raw";
import { getDeviceBreakdown } from "../shared/analytics/devices";
import devicesSrc from "../shared/analytics/devices.ts?raw";
import { getElementStats } from "../shared/analytics/elements";
import elementsSrc from "../shared/analytics/elements.ts?raw";
import { getFriction } from "../shared/analytics/friction";
import frictionSrc from "../shared/analytics/friction.ts?raw";
import { getSessionJourneys } from "../shared/analytics/journeys";
import journeysSrc from "../shared/analytics/journeys.ts?raw";
import { getOverview } from "../shared/analytics/overview";
import overviewSrc from "../shared/analytics/overview.ts?raw";
import { getPageStats } from "../shared/analytics/pages";
import pagesSrc from "../shared/analytics/pages.ts?raw";
import { getMetricTrends } from "../shared/analytics/trends";
import trendsSrc from "../shared/analytics/trends.ts?raw";
import { applyInitialSchema } from "../shared/db";
import { createAppsRepo } from "../shared/repositories/apps";
import { createEventsRepo } from "../shared/repositories/events";

describe("Tenant-scoped analytics isolation, >30d rollups, and static app_id guard", () => {
  const now = 1_800_000_000_000;
  let appAId: string;
  let appBId: string;

  beforeAll(async () => {
    await applyInitialSchema(env.DB);
    const appsRepo = createAppsRepo(env.DB);
    const eventsRepo = createEventsRepo(env.DB);

    const appA = await appsRepo.create({
      slug: "iso-a",
      name: "App A",
      origins: ["https://a.example"],
    });
    const appB = await appsRepo.create({
      slug: "iso-b",
      name: "App B",
      origins: ["https://b.example"],
    });
    appAId = appA.id;
    appBId = appB.id;

    // Seed identical paths, session IDs, builds, and selectors across both apps with distinct counts.
    await eventsRepo.ingestBatchAtomically({
      appId: appAId,
      batchId: "batch-shared-1",
      sessionId: "sess-shared",
      build: "build-v1",
      receivedAt: now - 1000,
      events: [
        { type: "page_view", ts: now - 5000, path: "/", meta: { vw: 1440 } },
        { type: "page_view", ts: now - 4000, path: "/pricing", meta: { vw: 1440 } },
        { type: "rage_click", ts: now - 3000, path: "/pricing", selector: "button.cta", text: "Buy" },
        { type: "scroll_depth", ts: now - 2000, path: "/pricing", value: 80 },
      ],
    });

    await eventsRepo.ingestBatchAtomically({
      appId: appBId,
      batchId: "batch-shared-1",
      sessionId: "sess-shared",
      build: "build-v1",
      receivedAt: now - 1000,
      events: [
        { type: "page_view", ts: now - 5000, path: "/", meta: { vw: 390 } },
        { type: "page_view", ts: now - 4500, path: "/%' OR 1=1 --", meta: { vw: 390 } },
        { type: "dead_click", ts: now - 3000, path: "/pricing", selector: "button.cta", text: "Buy" },
        { type: "dead_click", ts: now - 2500, path: "/pricing", selector: "button.cta", text: "Buy" },
      ],
    });

    await env.DB.prepare(
      `INSERT INTO app_meta (app_id, key, value, updated_at) VALUES (?, 'doctor_probe', ?, ?)`,
    )
      .bind(appAId, String(now - 500), now - 500)
      .run();

    // Seed rollups for 60 days ago with distinct numbers per app.
    const oldDay = new Date(now - 60 * 86_400_000).toISOString().slice(0, 10);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO daily_page_rollups (app_id, day, path, daily_sessions, page_views, rage_clicks, dead_clicks, scroll_depth_sum, scroll_depth_count)
         VALUES (?, ?, '/pricing', 11, 25, 3, 1, 150, 2)`,
      ).bind(appAId, oldDay),
      env.DB.prepare(
        `INSERT INTO daily_type_rollups (app_id, day, type, count) VALUES (?, ?, 'page_view', 25)`,
      ).bind(appAId, oldDay),
      env.DB.prepare(
        `INSERT INTO daily_page_rollups (app_id, day, path, daily_sessions, page_views, rage_clicks, dead_clicks, scroll_depth_sum, scroll_depth_count)
         VALUES (?, ?, '/pricing', 99, 500, 40, 20, 900, 10)`,
      ).bind(appBId, oldDay),
      env.DB.prepare(
        `INSERT INTO daily_type_rollups (app_id, day, type, count) VALUES (?, ?, 'page_view', 500)`,
      ).bind(appBId, oldDay),
    ]);
  });

  it("isolates every raw read model strictly by app_id", async () => {
    const filterA = { appId: appAId, since: now - 7 * 86_400_000 };
    const filterB = { appId: appBId, since: now - 7 * 86_400_000 };

    const [ovA, ovB] = await Promise.all([
      getOverview(env.DB, filterA, now),
      getOverview(env.DB, filterB, now),
    ]);
    expect(ovA.sessionsMode).toBe("exact");
    expect(ovA.rageClicks).toBe(1);
    expect(ovA.deadClicks).toBe(0);
    expect(ovB.rageClicks).toBe(0);
    expect(ovB.deadClicks).toBe(2);

    const [pagesA, pagesB] = await Promise.all([
      getPageStats(env.DB, filterA, 50, now),
      getPageStats(env.DB, filterB, 50, now),
    ]);
    expect(pagesA.pages.map((p) => p.path)).not.toContain("/%' OR 1=1 --");
    expect(pagesB.pages.map((p) => p.path)).toContain("/%' OR 1=1 --");

    const [elA, elB] = await Promise.all([
      getElementStats(env.DB, filterA),
      getElementStats(env.DB, filterB),
    ]);
    expect(elA[0]?.rageClicks).toBe(1);
    expect(elA[0]?.deadClicks).toBe(0);
    expect(elB[0]?.rageClicks).toBe(0);
    expect(elB[0]?.deadClicks).toBe(2);

    const [devA, devB] = await Promise.all([
      getDeviceBreakdown(env.DB, filterA),
      getDeviceBreakdown(env.DB, filterB),
    ]);
    expect(devA.find((d) => d.device === "desktop")?.sessions).toBe(1);
    expect(devA.find((d) => d.device === "mobile")?.sessions).toBe(0);
    expect(devB.find((d) => d.device === "mobile")?.sessions).toBe(1);
    expect(devB.find((d) => d.device === "desktop")?.sessions).toBe(0);

    const [jA, jB] = await Promise.all([
      getSessionJourneys(env.DB, filterA),
      getSessionJourneys(env.DB, filterB),
    ]);
    expect(jA[0]?.paths).toEqual(["/", "/pricing"]);
    expect(jB[0]?.paths).toEqual(["/", "/%' OR 1=1 --"]);

    const [bA, bB] = await Promise.all([getBuilds(env.DB, filterA), getBuilds(env.DB, filterB)]);
    expect(bA[0]?.rageClicks).toBe(1);
    expect(bB[0]?.deadClicks).toBe(2);

    const [fA, fB] = await Promise.all([
      getFriction(env.DB, filterA),
      getFriction(env.DB, filterB),
    ]);
    expect(fA.rageClicks).toBe(1);
    expect(fB.deadClicks).toBe(2);

    const [hA, hB] = await Promise.all([
      getCaptureHealth(env.DB, appAId, { now, alertWebhookConfigured: true }),
      getCaptureHealth(env.DB, appBId, { now, alertWebhookConfigured: false }),
    ]);
    expect(hA.lastDoctorProbeAt).toBe(now - 500);
    expect(hA.alertWebhookConfigured).toBe(true);
    expect(hB.lastDoctorProbeAt).toBeNull();
    expect(hB.alertWebhookConfigured).toBe(false);
  });

  it("queries daily rollups with sessionsMode='daily_sum' when since exceeds retention", async () => {
    const since90d = now - 90 * 86_400_000;
    const filterA = { appId: appAId, since: since90d };
    const filterB = { appId: appBId, since: since90d };

    const [ovA, ovB] = await Promise.all([
      getOverview(env.DB, filterA, now),
      getOverview(env.DB, filterB, now),
    ]);
    expect(ovA.sessionsMode).toBe("daily_sum");
    expect(ovA.sessions).toBe(11);
    expect(ovA.pageViews).toBe(25);
    expect(ovA.avgScrollDepth).toBe(75);
    expect(ovB.sessions).toBe(99);
    expect(ovB.pageViews).toBe(500);

    const pagesA = await getPageStats(env.DB, filterA, 50, now);
    expect(pagesA.sessionsMode).toBe("daily_sum");
    expect(pagesA.pages).toEqual([
      {
        path: "/pricing",
        sessions: 11,
        pageViews: 25,
        rageClicks: 3,
        deadClicks: 1,
        avgScrollDepth: 75,
      },
    ]);

    const trendsA = await getMetricTrends(env.DB, filterA, now);
    expect(trendsA.sessionsMode).toBe("daily_sum");
    expect(trendsA.buckets).toHaveLength(1);
    expect(trendsA.buckets[0]?.sessions).toBe(11);
    expect(trendsA.buckets[0]?.totalEvents).toBe(25);
  });

  it("static guard: every analytics SQL query touching tenant tables filters by app_id", () => {
    const modules: Record<string, string> = {
      "overview.ts": overviewSrc,
      "pages.ts": pagesSrc,
      "elements.ts": elementsSrc,
      "trends.ts": trendsSrc,
      "journeys.ts": journeysSrc,
      "devices.ts": devicesSrc,
      "builds.ts": buildsSrc,
      "friction.ts": frictionSrc,
      "capture-health.ts": captureHealthSrc,
    };
    const tenantTableRe = /\bFROM\s+(events|daily_page_rollups|daily_type_rollups|ingest_batches|app_meta)\b/i;

    for (const [name, src] of Object.entries(modules)) {
      const sqlLiterals = src.match(/`[\s\S]*?`/g) ?? [];
      for (const literal of sqlLiterals) {
        if (!tenantTableRe.test(literal)) continue;
        const hasAppIdFilter =
          /\bWHERE\b[\s\S]*?\bapp_id\s*=\s*\?/i.test(literal) ||
          /\bWHERE\s+\$\{clause\}/i.test(literal);
        expect(hasAppIdFilter, `${name} SQL missing app_id filter: ${literal}`).toBe(true);
      }
    }
  });
});
