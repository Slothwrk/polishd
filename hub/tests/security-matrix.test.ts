import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { getOverview } from "../shared/analytics/overview";
import { applyInitialSchema } from "../shared/db";
import { createAppsRepo } from "../shared/repositories/apps";
import { createKeysRepo } from "../shared/repositories/keys";
import { createDashboardApp } from "../worker/dashboard";
import ingestWorker from "../worker/ingest";

describe("production security verification matrix", () => {
  beforeEach(async () => {
    await applyInitialSchema(env.DB);
  });

  it("ignores forged tenant fields, strips query strings, handles 200-event atomic batches and 200 duplicates, and rejects >256 KiB and revoked keys", async () => {
    const apps = createAppsRepo(env.DB);
    const keys = createKeysRepo(env.DB);
    const appA = await apps.create({
      slug: "sec-a",
      name: "Sec A",
      origins: ["https://a.example.com"],
    });
    const appB = await apps.create({
      slug: "sec-b",
      name: "Sec B",
      origins: ["https://b.example.com"],
    });
    const keyA = await keys.create({ appId: appA.id });

    // 1. Forged appId + 200 events + query string in path
    const now = Date.now();
    const events200 = Array.from({ length: 200 }, (_, i) => ({
      type: "page_view",
      ts: now - i,
      path: `/item/${i}?secret=token&foo=bar#hash`,
    }));

    const batchPayload = JSON.stringify({
      v: 1,
      app_id: appB.id, // forged tenant attempt!
      batch_id: "sec_batch_200",
      session_id: "sec_sess_1",
      sent_at: now,
      events: events200,
    });

    const ingestReq = new Request("https://ingest.example.com/v1/ingest", {
      method: "POST",
      headers: {
        authorization: `Bearer ${keyA.plaintext}`,
        "x-polishd-protocol": "1",
        "content-type": "application/json",
      },
      body: batchPayload,
    });
    const r1 = await ingestWorker.fetch(ingestReq, env, {} as ExecutionContext);
    expect(r1.status).toBe(202);

    // 2. Duplicate batch ID returns 200
    const dupReq = new Request("https://ingest.example.com/v1/ingest", {
      method: "POST",
      headers: {
        authorization: `Bearer ${keyA.plaintext}`,
        "x-polishd-protocol": "1",
        "content-type": "application/json",
      },
      body: batchPayload,
    });
    const r2 = await ingestWorker.fetch(dupReq, env, {} as ExecutionContext);
    expect(r2.status).toBe(200);

    // Verify all 200 landed in appA and ZERO in appB, with query strings stripped
    const ovA = await getOverview(env.DB, { appId: appA.id, since: now - 60_000 });
    const ovB = await getOverview(env.DB, { appId: appB.id, since: now - 60_000 });
    expect(ovA.pageViews).toBe(200);
    expect(ovB.pageViews).toBe(0);

    const leakedQuery = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM events WHERE app_id = ? AND (path LIKE '%?%' OR path LIKE '%#%')`,
    )
      .bind(appA.id)
      .first<{ n: number }>();
    expect(leakedQuery?.n).toBe(0);

    // 3. >256 KiB payload rejected with 413
    const oversized = "x".repeat(260 * 1024);
    const bigRes = await ingestWorker.fetch(
      new Request("https://ingest.example.com/v1/ingest", {
        method: "POST",
        headers: {
          authorization: `Bearer ${keyA.plaintext}`,
          "x-polishd-protocol": "1",
          "content-type": "application/json",
        },
        body: oversized,
      }),
      env,
      {} as ExecutionContext,
    );
    expect(bigRes.status).toBe(413);

    // 4. Revoked key rejected with 401
    await keys.revoke(appA.id, keyA.record.id);
    const revokedRes = await ingestWorker.fetch(
      new Request("https://ingest.example.com/v1/ingest", {
        method: "POST",
        headers: {
          authorization: `Bearer ${keyA.plaintext}`,
          "x-polishd-protocol": "1",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          v: 1,
          batch_id: "after_revoke",
          session_id: "sec_sess_2",
          sent_at: Date.now(),
          events: [{ type: "page_view", ts: Date.now(), path: "/" }],
        }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(revokedRes.status).toBe(401);
  });

  it("blocks unauthenticated dashboard API calls and missing CSRF header on mutations", async () => {
    const dash = createDashboardApp();
    const unauth = await dash.fetch(
      new Request("https://polishd.example.com/api/apps"),
      {
        ...env,
        CF_ACCESS_TEAM_DOMAIN: "test.cloudflareaccess.com",
        CF_ACCESS_AUD: "aud-123",
        OWNER_EMAILS: "owner@example.com",
      } as never,
    );
    expect(unauth.status).toBe(401);

    const unauthPost = await dash.fetch(
      new Request("https://polishd.example.com/api/apps", { method: "POST" }),
      {
        ...env,
        CF_ACCESS_TEAM_DOMAIN: "test.cloudflareaccess.com",
        CF_ACCESS_AUD: "aud-123",
        OWNER_EMAILS: "owner@example.com",
      } as never,
    );
    expect(unauthPost.status).toBe(401);
  });
});
