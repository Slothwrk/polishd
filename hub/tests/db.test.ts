import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, test } from "vitest";
import { applyInitialSchema } from "../shared/db";
import { hashIngestKey } from "../shared/keys";
import { createAppsRepo } from "../shared/repositories/apps";
import { createEventsRepo } from "../shared/repositories/events";
import { LAST_USED_THROTTLE_MS, createKeysRepo } from "../shared/repositories/keys";

describe("D1 schema and tenant-scoped repositories", () => {
  beforeAll(async () => {
    await applyInitialSchema(env.DB);
  });

  test("creates all required v1 tables and excludes app_memberships", async () => {
    const { results } = await env.DB.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
    ).all<{ name: string }>();
    const names = new Set(results.map((r) => r.name));
    const expected = [
      "apps",
      "ingest_keys",
      "ingest_batches",
      "events",
      "app_meta",
      "audit_log",
      "security_events",
      "daily_page_rollups",
      "daily_type_rollups",
      "snapshot_runs",
      "snapshots",
      "ai_runs",
      "exports",
    ];
    for (const table of expected) {
      expect(names.has(table)).toBe(true);
    }
    expect(names.has("app_memberships")).toBe(false);
  });

  test("inserts a 200-event batch atomically, deduplicates repeats, and isolates overlapping apps", async () => {
    const apps = createAppsRepo(env.DB);
    const eventsRepo = createEventsRepo(env.DB);

    const appA = await apps.create({ slug: "app-a", name: "App A", origins: ["https://a.test"] });
    const appB = await apps.create({ slug: "app-b", name: "App B", origins: ["https://b.test"] });
    const now = Date.now();

    const twoHundred = Array.from({ length: 200 }, (_, i) => ({
      type: "page_view" as const,
      ts: now + i,
      path: `/p/${i}`,
    }));

    const first = await eventsRepo.ingestBatchAtomically({
      appId: appA.id,
      batchId: "batch-overlap-1",
      sessionId: "same-session",
      build: "sha-a",
      events: twoHundred,
      receivedAt: now,
    });
    expect(first).toEqual({ status: "accepted", stored: 200 });

    // Duplicate (appA, batch-overlap-1) returns duplicate and inserts 0 rows.
    const dup = await eventsRepo.ingestBatchAtomically({
      appId: appA.id,
      batchId: "batch-overlap-1",
      sessionId: "same-session",
      build: "sha-a",
      events: twoHundred,
      receivedAt: now + 1000,
    });
    expect(dup).toEqual({ status: "duplicate", stored: 0 });

    // Same batchId + sessionId for appB succeeds and stays isolated.
    const otherApp = await eventsRepo.ingestBatchAtomically({
      appId: appB.id,
      batchId: "batch-overlap-1",
      sessionId: "same-session",
      build: "sha-b",
      events: [{ type: "page_view", ts: now, path: "/p/0" }],
      receivedAt: now,
    });
    expect(otherApp).toEqual({ status: "accepted", stored: 1 });

    const countA = await env.DB.prepare(`SELECT COUNT(*) AS c FROM events WHERE app_id = ?`)
      .bind(appA.id)
      .first<{ c: number }>();
    const countB = await env.DB.prepare(`SELECT COUNT(*) AS c FROM events WHERE app_id = ?`)
      .bind(appB.id)
      .first<{ c: number }>();
    expect(countA?.c).toBe(200);
    expect(countB?.c).toBe(1);
  });

  test("key lifecycle stores hash only, revokes, rotates atomically, and throttles touchLastUsed", async () => {
    const apps = createAppsRepo(env.DB);
    const keys = createKeysRepo(env.DB);

    const app = await apps.create({ slug: "key-test", name: "Key Test", origins: ["https://k.test"] });
    const created = await keys.create({ appId: app.id });
    expect(created.plaintext).toMatch(/^plh_[0-9a-f]{64}$/);

    const hash = await hashIngestKey(created.plaintext);
    const found = await keys.findActiveByHash(hash);
    expect(found?.id).toBe(created.record.id);
    expect(found?.secretHash).toBe(hash);

    // Throttled touchLastUsed: first write updates, within 5 min skips, after 5 min updates.
    const t0 = 1_765_000_000_000;
    expect(await keys.touchLastUsed(created.record.id, t0, null)).toBe(true);
    expect(await keys.touchLastUsed(created.record.id, t0 + LAST_USED_THROTTLE_MS - 1000, t0)).toBe(false);
    expect(await keys.touchLastUsed(created.record.id, t0 + LAST_USED_THROTTLE_MS + 1000, t0)).toBe(true);

    // Rotate revokes old key and creates active replacement atomically.
    const rotated = await keys.rotate(app.id, created.record.id);
    expect(rotated).not.toBeNull();
    expect(await keys.findActiveByHash(hash)).toBeNull();
    const newHash = await hashIngestKey(rotated!.plaintext);
    expect((await keys.findActiveByHash(newHash))?.id).toBe(rotated!.record.id);

    // Revoke immediately invalidates lookup.
    expect(await keys.revoke(app.id, rotated!.record.id)).toBe(true);
    expect(await keys.findActiveByHash(newHash)).toBeNull();
  });
});
