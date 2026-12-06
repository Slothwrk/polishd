import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { clearJwksCacheForTests } from "../shared/access-jwt";
import { applyInitialSchema } from "../shared/db";
import { hashIngestKey } from "../shared/keys";
import { createKeysRepo } from "../shared/repositories/keys";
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

async function makeSignedOwnerToken() {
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
  pubJwk.kid = "admin-kid";

  const nowSec = Math.floor(Date.now() / 1000);
  const h = toBase64Url(JSON.stringify({ alg: "RS256", kid: "admin-kid", typ: "JWT" }));
  const p = toBase64Url(
    JSON.stringify({
      sub: "owner-sub",
      email: "owner@example.com",
      iss: "https://slothwrk.cloudflareaccess.com",
      aud: ["aud-polishd-hub"],
      exp: nowSec + 600,
    }),
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(`${h}.${p}`)),
  );
  const token = `${h}.${p}.${toBase64Url(sig)}`;
  const jwksFetcher: typeof fetch = async () =>
    new Response(JSON.stringify({ keys: [pubJwk] }), { status: 200 });
  return { token, jwksFetcher };
}

describe("Admin apps and keys APIs", () => {
  let token: string;
  let jwksFetcher: typeof fetch;
  let runtimeEnv: DashboardRuntimeEnv;

  beforeAll(async () => {
    clearJwksCacheForTests();
    await applyInitialSchema(env.DB);
    const auth = await makeSignedOwnerToken();
    token = auth.token;
    jwksFetcher = auth.jwksFetcher;
    runtimeEnv = {
      ...(env as unknown as DashboardRuntimeEnv),
      ACCESS_TEAM_DOMAIN: "slothwrk.cloudflareaccess.com",
      ACCESS_AUDIENCE: "aud-polishd-hub",
      OWNER_EMAILS: "owner@example.com",
    };
  });

  function appFetch(path: string, init: RequestInit = {}) {
    const app = createDashboardApp({ jwksFetcher });
    const headers = new Headers(init.headers);
    if (!headers.has("cf-access-jwt-assertion")) {
      headers.set("cf-access-jwt-assertion", token);
    }
    if (init.method && init.method !== "GET" && !headers.has("x-polishd-request")) {
      headers.set("x-polishd-request", "1");
    }
    return app.fetch(new Request(`https://polishd.test${path}`, { ...init, headers }), runtimeEnv);
  }

  it("validates slug/origins, rejects duplicate slug with 409, and writes atomic audit rows", async () => {
    // Bad slug & http origin -> 400
    const bad = await appFetch("/api/apps", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "BAD_SLUG", name: "Bad", origins: ["http://insecure.example"] }),
    });
    expect(bad.status).toBe(400);

    // Valid app -> 201
    const created = await appFetch("/api/apps", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: "spen-prod",
        name: "Spen",
        origins: ["https://spen.example"],
        retentionDays: 30,
        captureSampleRate: 0.75,
      }),
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as { app: { id: string; slug: string } };
    expect(createdBody.app.slug).toBe("spen-prod");

    // Duplicate slug -> 409
    const dup = await appFetch("/api/apps", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: "spen-prod",
        name: "Spen 2",
        origins: ["https://spen2.example"],
      }),
    });
    expect(dup.status).toBe(409);

    // Audit log has app.create
    const audit = await env.DB.prepare(
      `SELECT actor, action, app_id FROM audit_log WHERE app_id = ? AND action = 'app.create'`,
    )
      .bind(createdBody.app.id)
      .first<{ actor: string; action: string; app_id: string }>();
    expect(audit).toEqual({
      actor: "owner@example.com",
      action: "app.create",
      app_id: createdBody.app.id,
    });
  });

  it("creates, lists without hashes, rotates atomically, and revokes ingest keys", async () => {
    const appRes = await appFetch("/api/apps", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: "keys-app",
        name: "Keys App",
        origins: ["https://keys.example"],
      }),
    });
    const { app } = (await appRes.json()) as { app: { id: string } };

    // Create key -> returns plaintext once, no secretHash
    const createRes = await appFetch(`/api/apps/${app.id}/keys`, { method: "POST" });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      key: { id: string; prefix: string; secretHash?: string };
      plaintext: string;
    };
    expect(created.plaintext).toMatch(/^plh_[0-9a-f]{64}$/);
    expect(created.key.secretHash).toBeUndefined();

    // List keys -> prefix/status only, never plaintext or hash
    const listRes = await appFetch(`/api/apps/${app.id}/keys`);
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { keys: Record<string, unknown>[] };
    expect(listBody.keys).toHaveLength(1);
    expect(listBody.keys[0]!.secretHash).toBeUndefined();
    expect(listBody.keys[0]!.plaintext).toBeUndefined();

    // Rotate -> old key immediately inactive, new key active
    const rotateRes = await appFetch(`/api/apps/${app.id}/keys/${created.key.id}/rotate`, {
      method: "POST",
    });
    expect(rotateRes.status).toBe(201);
    const rotated = (await rotateRes.json()) as {
      key: { id: string };
      plaintext: string;
      rotatedFromKeyId: string;
    };
    expect(rotated.rotatedFromKeyId).toBe(created.key.id);

    const keysRepo = createKeysRepo(env.DB);
    expect(await keysRepo.findActiveByHash(await hashIngestKey(created.plaintext))).toBeNull();
    expect(await keysRepo.findActiveByHash(await hashIngestKey(rotated.plaintext))).not.toBeNull();

    // Revoke replacement key -> immediately invalidates lookup
    const revokeRes = await appFetch(`/api/apps/${app.id}/keys/${rotated.key.id}/revoke`, {
      method: "POST",
    });
    expect(revokeRes.status).toBe(200);
    expect(await keysRepo.findActiveByHash(await hashIngestKey(rotated.plaintext))).toBeNull();

    const auditActions = await env.DB.prepare(
      `SELECT action FROM audit_log WHERE app_id = ? ORDER BY id ASC`,
    )
      .bind(app.id)
      .all<{ action: string }>();
    expect(auditActions.results.map((r) => r.action)).toEqual([
      "app.create",
      "key.create",
      "key.rotate",
      "key.revoke",
    ]);
  });
});
