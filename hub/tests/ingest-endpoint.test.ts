import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { applyInitialSchema } from "../shared/db";
import { createAppsRepo } from "../shared/repositories/apps";
import { createKeysRepo } from "../shared/repositories/keys";
import { shouldSampleSession } from "../shared/sampling";
import ingestWorker from "../worker/ingest";

describe("POST /v1/ingest and POST /v1/probe", () => {
  beforeAll(async () => {
    await applyInitialSchema(env.DB);
  });

  async function seedAppAndKey(opts: { slug: string; sampleRate?: number; enabled?: boolean }) {
    const appsRepo = createAppsRepo(env.DB);
    const keysRepo = createKeysRepo(env.DB);
    const app = await appsRepo.create({
      slug: opts.slug,
      name: opts.slug,
      origins: [`https://${opts.slug}.example`],
      captureSampleRate: opts.sampleRate ?? 1.0,
    });
    if (opts.enabled === false) {
      await appsRepo.setEnabled(app.id, false);
    }
    const { record: keyRow, plaintext } = await keysRepo.create({ appId: app.id });
    return { app, keyRow, plaintext };
  }

  function makeBatchBody(overrides: Record<string, unknown> = {}) {
    return {
      v: 1,
      batch_id: crypto.randomUUID(),
      session_id: "sess_test_1",
      build: "sha-abc",
      sent_at: Date.now(),
      events: [
        { type: "page_view", ts: Date.now(), path: "/dashboard?token=secret#frag" },
        { type: "click", ts: Date.now(), path: "/dashboard", selector: "button.save" },
      ],
      ...overrides,
    };
  }

  it("accepts valid batches (202), deduplicates (200), ignores forged tenant fields, and strips query strings", async () => {
    const { app, plaintext } = await seedAppAndKey({ slug: "ingest-ok" });
    const batch = makeBatchBody({
      app_id: "app_victim",
      tenant_id: "victim",
      account: "victim",
      project: "victim",
    });

    const res1 = await SELF.fetch("https://ingest.test/v1/ingest", {
      method: "POST",
      headers: {
        authorization: `Bearer ${plaintext}`,
        "content-type": "application/json",
        "x-polishd-protocol": "1",
        "cf-connecting-ip": "203.0.113.42",
      },
      body: JSON.stringify(batch),
    });
    expect(res1.status).toBe(202);
    expect(await res1.json()).toEqual({ ok: true, status: "accepted", stored: 2 });

    // Duplicate returns 200 and stores 0 additional events.
    const res2 = await SELF.fetch("https://ingest.test/v1/ingest", {
      method: "POST",
      headers: {
        authorization: `Bearer ${plaintext}`,
        "content-type": "application/json",
        "x-polishd-protocol": "1",
      },
      body: JSON.stringify(batch),
    });
    expect(res2.status).toBe(200);
    expect(await res2.json()).toEqual({ ok: true, status: "duplicate", stored: 0 });

    const rows = await env.DB.prepare(
      `SELECT app_id, path FROM events WHERE batch_id = ? ORDER BY id ASC`,
    )
      .bind(batch.batch_id)
      .all<{ app_id: string; path: string }>();
    expect(rows.results).toHaveLength(2);
    expect(rows.results[0]).toEqual({ app_id: app.id, path: "/dashboard" });
  });

  it("rejects unknown or revoked keys with 401 and never stores raw IP", async () => {
    const { keyRow, plaintext } = await seedAppAndKey({ slug: "ingest-revoked" });
    const keysRepo = createKeysRepo(env.DB);
    await keysRepo.revoke(keyRow.appId, keyRow.id);

    const rawIp = "198.51.100.77";
    const res = await SELF.fetch("https://ingest.test/v1/ingest", {
      method: "POST",
      headers: {
        authorization: `Bearer ${plaintext}`,
        "content-type": "application/json",
        "x-polishd-protocol": "1",
        "cf-connecting-ip": rawIp,
      },
      body: JSON.stringify(makeBatchBody()),
    });
    expect(res.status).toBe(401);

    const secRows = await env.DB.prepare(
      `SELECT ip_hash, key_prefix, reason FROM security_events WHERE kind = 'ingest_auth_invalid_key'`,
    ).all<{ ip_hash: string; key_prefix: string | null; reason: string }>();
    expect(secRows.results.length).toBeGreaterThanOrEqual(1);
    for (const row of secRows.results) {
      expect(row.ip_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.ip_hash).not.toContain(rawIp);
      expect(row.key_prefix).toBe(plaintext.slice(0, 12));
      expect(row.reason).not.toContain(rawIp);
      expect(row.reason).not.toContain(plaintext);
    }
  });

  it("rejects disabled apps with 403, malformed bodies with 400, and >256 KiB bodies with 413", async () => {
    const disabled = await seedAppAndKey({ slug: "ingest-disabled", enabled: false });
    const res403 = await SELF.fetch("https://ingest.test/v1/ingest", {
      method: "POST",
      headers: {
        authorization: `Bearer ${disabled.plaintext}`,
        "content-type": "application/json",
        "x-polishd-protocol": "1",
      },
      body: JSON.stringify(makeBatchBody()),
    });
    expect(res403.status).toBe(403);

    const active = await seedAppAndKey({ slug: "ingest-errors" });
    const resBadProto = await SELF.fetch("https://ingest.test/v1/ingest", {
      method: "POST",
      headers: {
        authorization: `Bearer ${active.plaintext}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(makeBatchBody()),
    });
    expect(resBadProto.status).toBe(400);

    const res400 = await SELF.fetch("https://ingest.test/v1/ingest", {
      method: "POST",
      headers: {
        authorization: `Bearer ${active.plaintext}`,
        "content-type": "application/json",
        "x-polishd-protocol": "1",
      },
      body: "{not-json",
    });
    expect(res400.status).toBe(400);

    const res413 = await SELF.fetch("https://ingest.test/v1/ingest", {
      method: "POST",
      headers: {
        authorization: `Bearer ${active.plaintext}`,
        "content-type": "application/json",
        "x-polishd-protocol": "1",
      },
      body: JSON.stringify({
        ...makeBatchBody(),
        events: [{ type: "page_view", ts: Date.now(), path: "/" + "x".repeat(260 * 1024) }],
      }),
    });
    expect(res413.status).toBe(413);
  });

  it("enforces deterministic session sampling and returns 202 sampled_out", async () => {
    const { app, plaintext } = await seedAppAndKey({ slug: "ingest-sampled", sampleRate: 0 });
    const batch = makeBatchBody();
    const res = await SELF.fetch("https://ingest.test/v1/ingest", {
      method: "POST",
      headers: {
        authorization: `Bearer ${plaintext}`,
        "content-type": "application/json",
        "x-polishd-protocol": "1",
      },
      body: JSON.stringify(batch),
    });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true, status: "sampled_out", stored: 0 });

    // Retrying the sampled-out batch returns 200 duplicate.
    const dupRes = await SELF.fetch("https://ingest.test/v1/ingest", {
      method: "POST",
      headers: {
        authorization: `Bearer ${plaintext}`,
        "content-type": "application/json",
        "x-polishd-protocol": "1",
      },
      body: JSON.stringify(batch),
    });
    expect(dupRes.status).toBe(200);
    expect(await dupRes.json()).toEqual({ ok: true, status: "duplicate", stored: 0 });

    const count = await env.DB.prepare(`SELECT COUNT(*) as c FROM events WHERE app_id = ?`)
      .bind(app.id)
      .first<{ c: number }>();
    expect(count?.c).toBe(0);

    // Determinism check for 0.5 rate across repeated calls.
    const d1 = await shouldSampleSession(app.id, "sess-det-1", 0.5);
    const d2 = await shouldSampleSession(app.id, "sess-det-1", 0.5);
    expect(d1).toBe(d2);
  });

  it("returns 429 when native rate limiter rejects", async () => {
    const { plaintext } = await seedAppAndKey({ slug: "ingest-rl" });
    const req = new Request("https://ingest.test/v1/ingest", {
      method: "POST",
      headers: {
        authorization: `Bearer ${plaintext}`,
        "content-type": "application/json",
        "x-polishd-protocol": "1",
      },
      body: JSON.stringify(makeBatchBody()),
    });
    const res = await ingestWorker.fetch(
      req,
      {
        ...env,
        KEY_LIMITER: { limit: async () => ({ success: false }) },
      },
      {} as ExecutionContext,
    );
    expect(res.status).toBe(429);
  });

  it("handles POST /v1/probe by writing app_meta.doctor_probe without inserting events", async () => {
    const { app, plaintext } = await seedAppAndKey({ slug: "ingest-probe" });
    const res = await SELF.fetch("https://ingest.test/v1/probe", {
      method: "POST",
      headers: {
        authorization: `Bearer ${plaintext}`,
        "content-type": "application/json",
      },
      body: "{}",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: "probe" });

    const meta = await env.DB.prepare(
      `SELECT value FROM app_meta WHERE app_id = ? AND key = 'doctor_probe'`,
    )
      .bind(app.id)
      .first<{ value: string }>();
    expect(Number(meta?.value)).toBeGreaterThan(0);

    const events = await env.DB.prepare(`SELECT COUNT(*) as c FROM events WHERE app_id = ?`)
      .bind(app.id)
      .first<{ c: number }>();
    expect(events?.c).toBe(0);
  });
});
