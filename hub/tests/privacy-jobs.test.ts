import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { backupControlPlane } from "../shared/backup";
import { applyInitialSchema } from "../shared/db";
import { deleteAppData } from "../shared/deletion";
import { createAppExport } from "../shared/export";
import { createAppsRepo } from "../shared/repositories/apps";
import { createEventsRepo } from "../shared/repositories/events";
import { createKeysRepo } from "../shared/repositories/keys";
import { runRetention } from "../shared/retention";
import { rebuildDailyRollups } from "../shared/rollups";

describe("privacy, rollups, retention, export, deletion, and backup jobs", () => {
  beforeEach(async () => {
    await applyInitialSchema(env.DB);
  });

  it("rebuilds idempotent rollups and runs per-app retention without affecting other apps", async () => {
    const apps = createAppsRepo(env.DB);
    const events = createEventsRepo(env.DB);
    const shortApp = await apps.create({
      slug: "short-ret",
      name: "Short Retention",
      origins: ["https://short.example.com"],
      retentionDays: 7,
    });
    const longApp = await apps.create({
      slug: "long-ret",
      name: "Long Retention",
      origins: ["https://long.example.com"],
      retentionDays: 60,
    });

    const now = Date.UTC(2026, 11, 6, 12, 0, 0);
    const oldTs = now - 20 * 86_400_000;

    await events.ingestBatchAtomically({
      appId: shortApp.id,
      batchId: "b_short_old",
      sessionId: "s1",
      build: null,
      events: [{ type: "page_view", ts: oldTs, path: "/old" }],
      receivedAt: oldTs,
    });
    await events.ingestBatchAtomically({
      appId: shortApp.id,
      batchId: "b_short_now",
      sessionId: "s2",
      build: null,
      events: [
        { type: "page_view", ts: now, path: "/home" },
        { type: "rage_click", ts: now, path: "/home" },
      ],
      receivedAt: now,
    });
    await events.ingestBatchAtomically({
      appId: longApp.id,
      batchId: "b_long_old",
      sessionId: "s3",
      build: null,
      events: [{ type: "page_view", ts: oldTs, path: "/keep" }],
      receivedAt: oldTs,
    });

    const day = new Date(now).toISOString().slice(0, 10);
    const r1 = await rebuildDailyRollups({ DB: env.DB }, day, now);
    const r2 = await rebuildDailyRollups({ DB: env.DB }, day, now);
    expect(r1.rows).toBeGreaterThan(0);
    expect(r2.rows).toBe(r1.rows);

    const rollup = await env.DB.prepare(
      `SELECT page_views, rage_clicks, daily_sessions FROM daily_page_rollups
       WHERE app_id = ? AND day = ? AND path = '/home'`,
    )
      .bind(shortApp.id, day)
      .first<{ page_views: number; rage_clicks: number; daily_sessions: number }>();
    expect(rollup).toEqual({ page_views: 1, rage_clicks: 1, daily_sessions: 1 });

    const deleted = await runRetention({ DB: env.DB }, now);
    expect(deleted[shortApp.id]).toBe(1);
    expect(deleted[longApp.id]).toBe(0);

    const longRemaining = await env.DB.prepare(`SELECT COUNT(*) AS n FROM events WHERE app_id = ?`)
      .bind(longApp.id)
      .first<{ n: number }>();
    expect(longRemaining?.n).toBe(1);
  });

  it("exports app data, backs up control plane without secrets, and deletes app data with tombstone", async () => {
    const apps = createAppsRepo(env.DB);
    const keys = createKeysRepo(env.DB);
    const events = createEventsRepo(env.DB);

    const app = await apps.create({
      slug: "del-app",
      name: "Delete Me",
      origins: ["https://del.example.com"],
    });
    const minted = await keys.create({ appId: app.id });
    const now = Date.now();
    await events.ingestBatchAtomically({
      appId: app.id,
      batchId: "b_del",
      sessionId: "s1",
      build: null,
      events: [{ type: "page_view", ts: now, path: "/bye" }],
      receivedAt: now,
    });

    const exp = await createAppExport({ DB: env.DB, BUCKET: env.BUCKET }, app.id, "owner@example.com", now);
    const expObj = await env.BUCKET.get(exp.objectKey);
    expect(expObj).not.toBeNull();
    const expText = await expObj!.text();
    expect(expText).toContain("/bye");
    expect(expText).not.toContain(minted.plaintext);

    const backup = await backupControlPlane({ DB: env.DB, BUCKET: env.BUCKET }, now);
    const backupObj = await env.BUCKET.get(backup.objectKey);
    expect(backupObj).not.toBeNull();
    const backupText = await backupObj!.text();
    expect(backupText).toContain("del-app");
    expect(backupText).not.toContain(minted.plaintext);
    expect(backupText).not.toContain("secret_hash");

    await deleteAppData({ DB: env.DB, BUCKET: env.BUCKET }, app.id, "owner@example.com", now);

    const remainingApp = await apps.getById(app.id);
    expect(remainingApp).toBeNull();
    const expAfter = await env.BUCKET.get(exp.objectKey);
    expect(expAfter).toBeNull();
    const tombstone = await env.DB.prepare(
      `SELECT action FROM audit_log WHERE app_id = ? AND action = 'app.delete'`,
    )
      .bind(app.id)
      .first<{ action: string }>();
    expect(tombstone?.action).toBe("app.delete");
  });
});
