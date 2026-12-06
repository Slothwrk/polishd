import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { clearJwksCacheForTests } from "../shared/access-jwt";
import { applyInitialSchema } from "../shared/db";
import { createAppsRepo } from "../shared/repositories/apps";
import { createEventsRepo } from "../shared/repositories/events";
import { createDashboardApp } from "../worker/dashboard";
import type { DashboardRuntimeEnv } from "../worker/dashboard-types";

function toBase64Url(data: Uint8Array | string): string {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function makeOwnerAuth() {
  const pair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const pubJwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey & {
    kid?: string;
  };
  pubJwk.kid = "dash-kid";
  const nowSec = Math.floor(Date.now() / 1000);
  const h = toBase64Url(JSON.stringify({ alg: "RS256", kid: "dash-kid", typ: "JWT" }));
  const p = toBase64Url(
    JSON.stringify({
      sub: "owner-1",
      email: "owner@example.com",
      iss: "https://slothwrk.cloudflareaccess.com",
      aud: ["aud-polishd-hub"],
      exp: nowSec + 600,
    }),
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(`${h}.${p}`)),
  );
  return {
    token: `${h}.${p}.${toBase64Url(sig)}`,
    jwksFetcher: (async () =>
      new Response(JSON.stringify({ keys: [pubJwk] }), { status: 200 })) as typeof fetch,
  };
}

describe("Dashboard analytics API routes", () => {
  let token: string;
  let jwksFetcher: typeof fetch;
  let runtimeEnv: DashboardRuntimeEnv;
  let appId: string;

  beforeAll(async () => {
    clearJwksCacheForTests();
    await applyInitialSchema(env.DB);
    const auth = await makeOwnerAuth();
    token = auth.token;
    jwksFetcher = auth.jwksFetcher;
    runtimeEnv = {
      ...(env as unknown as DashboardRuntimeEnv),
      ACCESS_TEAM_DOMAIN: "slothwrk.cloudflareaccess.com",
      ACCESS_AUDIENCE: "aud-polishd-hub",
      OWNER_EMAILS: "owner@example.com",
    };

    const appsRepo = createAppsRepo(env.DB);
    const eventsRepo = createEventsRepo(env.DB);
    const app = await appsRepo.create({
      slug: "dash-analytics",
      name: "Dash Analytics",
      origins: ["https://dash.example"],
    });
    appId = app.id;
    const now = Date.now();
    await eventsRepo.ingestBatchAtomically({
      appId,
      batchId: "dash-b1",
      sessionId: "dash-s1",
      build: "sha-1",
      receivedAt: now,
      events: [
        { type: "page_view", ts: now - 1000, path: "/", meta: { vw: 1280 } },
        { type: "rage_click", ts: now - 500, path: "/", selector: "button.go" },
      ],
    });
  });

  function call(path: string, init: RequestInit = {}, withAuth = true) {
    const app = createDashboardApp({ jwksFetcher });
    const headers = new Headers(init.headers);
    if (withAuth) headers.set("cf-access-jwt-assertion", token);
    if (init.method && init.method !== "GET" && !headers.has("x-polishd-request")) {
      headers.set("x-polishd-request", "1");
    }
    return app.fetch(new Request(`https://polishd.test${path}`, { ...init, headers }), runtimeEnv);
  }

  it("returns 401 unauthenticated, 404 unknown app, 400 invalid params, and 405 on POST", async () => {
    expect((await call(`/api/apps/${appId}/analytics/overview`, {}, false)).status).toBe(401);
    expect((await call(`/api/apps/app_missing/analytics/overview`)).status).toBe(404);
    expect((await call(`/api/apps/${appId}/analytics/overview?range=999d`)).status).toBe(400);
    expect((await call(`/api/apps/${appId}/analytics/pages?limit=0`)).status).toBe(400);
    expect(
      (await call(`/api/apps/${appId}/analytics/overview`, { method: "POST" })).status,
    ).toBe(405);
  });

  it("returns tenant-scoped analytics across endpoints and switches to rollups for 90d range", async () => {
    const ov30 = await call(`/api/apps/${appId}/analytics/overview?range=30d`);
    expect(ov30.status).toBe(200);
    const ov30Body = (await ov30.json()) as {
      overview: { sessionsMode: string; pageViews: number; rageClicks: number };
    };
    expect(ov30Body.overview.sessionsMode).toBe("exact");
    expect(ov30Body.overview.pageViews).toBe(1);
    expect(ov30Body.overview.rageClicks).toBe(1);

    const ov90 = await call(`/api/apps/${appId}/analytics/overview?range=90d`);
    expect(ov90.status).toBe(200);
    const ov90Body = (await ov90.json()) as { overview: { sessionsMode: string } };
    expect(ov90Body.overview.sessionsMode).toBe("daily_sum");

    for (const sub of ["pages", "trends", "journeys", "elements", "devices", "builds", "friction", "health"]) {
      const res = await call(`/api/apps/${appId}/analytics/${sub}`);
      expect(res.status, sub).toBe(200);
    }
  });
});
