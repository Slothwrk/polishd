import { beforeEach, describe, expect, it } from "vitest";
import { clearJwksCacheForTests, verifyAccessJwt, type AccessAuthEnv } from "../shared/access-jwt";
import { requireMutationHeaders, requireOwner } from "../shared/api-security";

function toBase64Url(data: Uint8Array | string): string {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function generateRsaKeyPair(kid: string) {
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
  pubJwk.kid = kid;
  return { privateKey: pair.privateKey, pubJwk };
}

async function signJwt(
  privateKey: CryptoKey,
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
): Promise<string> {
  const h = toBase64Url(JSON.stringify(header));
  const p = toBase64Url(JSON.stringify(payload));
  const input = new TextEncoder().encode(`${h}.${p}`);
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, input));
  return `${h}.${p}.${toBase64Url(sig)}`;
}

describe("Cloudflare Access JWT verification and API security middleware", () => {
  const env: AccessAuthEnv = {
    ACCESS_TEAM_DOMAIN: "slothwrk.cloudflareaccess.com",
    ACCESS_AUDIENCE: "aud-polishd-hub",
    OWNER_EMAILS: "owner@example.com,admin@example.com",
  };
  const nowSec = 1_800_000_000;

  beforeEach(() => {
    clearJwksCacheForTests();
  });

  it("accepts valid RS256 tokens and supports kid rotation", async () => {
    const key1 = await generateRsaKeyPair("kid-1");
    const key2 = await generateRsaKeyPair("kid-2");
    let activeKeys = [key1.pubJwk];
    const jwksFetcher: typeof fetch = async () =>
      new Response(JSON.stringify({ keys: activeKeys }), { status: 200 });

    const token1 = await signJwt(
      key1.privateKey,
      { alg: "RS256", kid: "kid-1", typ: "JWT" },
      {
        sub: "user-1",
        email: "OWNER@example.com",
        iss: "https://slothwrk.cloudflareaccess.com",
        aud: ["aud-polishd-hub"],
        exp: nowSec + 300,
      },
    );
    const req1 = new Request("https://polishd.test/api/apps", {
      headers: { "cf-access-jwt-assertion": token1 },
    });
    const id1 = await verifyAccessJwt(req1, env, { jwksFetcher, nowSec });
    expect(id1).toEqual({ sub: "user-1", email: "owner@example.com" });

    // Rotate JWKS to kid-2; cache miss should trigger refresh and succeed.
    activeKeys = [key2.pubJwk];
    const token2 = await signJwt(
      key2.privateKey,
      { alg: "RS256", kid: "kid-2", typ: "JWT" },
      {
        sub: "user-1",
        email: "owner@example.com",
        iss: "https://slothwrk.cloudflareaccess.com",
        aud: ["aud-polishd-hub"],
        exp: nowSec + 300,
      },
    );
    const req2 = new Request("https://polishd.test/api/apps", {
      headers: { "cf-access-jwt-assertion": token2 },
    });
    const id2 = await verifyAccessJwt(req2, env, { jwksFetcher, nowSec: nowSec + 10 });
    expect(id2).toEqual({ sub: "user-1", email: "owner@example.com" });
  });

  it("rejects expired, wrong-aud, wrong-iss, alg=none, tampered, and missing tokens", async () => {
    const key = await generateRsaKeyPair("kid-1");
    const jwksFetcher: typeof fetch = async () =>
      new Response(JSON.stringify({ keys: [key.pubJwk] }), { status: 200 });

    const basePayload = {
      sub: "user-1",
      email: "owner@example.com",
      iss: "https://slothwrk.cloudflareaccess.com",
      aud: ["aud-polishd-hub"],
      exp: nowSec + 300,
    };

    // Missing token
    expect(
      await verifyAccessJwt(new Request("https://polishd.test/api/apps"), env, {
        jwksFetcher,
        nowSec,
      }),
    ).toBeNull();

    // Expired
    const expired = await signJwt(
      key.privateKey,
      { alg: "RS256", kid: "kid-1" },
      { ...basePayload, exp: nowSec - 1 },
    );
    expect(
      await verifyAccessJwt(
        new Request("https://polishd.test/api/apps", {
          headers: { "cf-access-jwt-assertion": expired },
        }),
        env,
        { jwksFetcher, nowSec },
      ),
    ).toBeNull();

    // Wrong audience
    const wrongAud = await signJwt(
      key.privateKey,
      { alg: "RS256", kid: "kid-1" },
      { ...basePayload, aud: ["other-aud"] },
    );
    expect(
      await verifyAccessJwt(
        new Request("https://polishd.test/api/apps", {
          headers: { "cf-access-jwt-assertion": wrongAud },
        }),
        env,
        { jwksFetcher, nowSec },
      ),
    ).toBeNull();

    // Wrong issuer
    const wrongIss = await signJwt(
      key.privateKey,
      { alg: "RS256", kid: "kid-1" },
      { ...basePayload, iss: "https://evil.cloudflareaccess.com" },
    );
    expect(
      await verifyAccessJwt(
        new Request("https://polishd.test/api/apps", {
          headers: { "cf-access-jwt-assertion": wrongIss },
        }),
        env,
        { jwksFetcher, nowSec },
      ),
    ).toBeNull();

    // alg=none
    const algNone = `${toBase64Url(JSON.stringify({ alg: "none", kid: "kid-1" }))}.${toBase64Url(JSON.stringify(basePayload))}.`;
    expect(
      await verifyAccessJwt(
        new Request("https://polishd.test/api/apps", {
          headers: { "cf-access-jwt-assertion": algNone },
        }),
        env,
        { jwksFetcher, nowSec },
      ),
    ).toBeNull();

    // Tampered payload
    const valid = await signJwt(key.privateKey, { alg: "RS256", kid: "kid-1" }, basePayload);
    const [h, , s] = valid.split(".");
    const tampered = `${h}.${toBase64Url(JSON.stringify({ ...basePayload, email: "attacker@evil.com" }))}.${s}`;
    expect(
      await verifyAccessJwt(
        new Request("https://polishd.test/api/apps", {
          headers: { "cf-access-jwt-assertion": tampered },
        }),
        env,
        { jwksFetcher, nowSec },
      ),
    ).toBeNull();
  });

  it("enforces OWNER_EMAILS (401/403 JSON) and X-Polishd-Request: 1 on mutations only", async () => {
    const key = await generateRsaKeyPair("kid-1");
    const jwksFetcher: typeof fetch = async () =>
      new Response(JSON.stringify({ keys: [key.pubJwk] }), { status: 200 });

    // Unauthenticated -> 401 JSON
    const unauth = await requireOwner(new Request("https://polishd.test/api/apps"), env, {
      jwksFetcher,
      nowSec,
    });
    expect(unauth).toBeInstanceOf(Response);
    expect((unauth as Response).status).toBe(401);
    expect((unauth as Response).headers.get("content-type")).toContain("application/json");

    // Non-owner -> 403 JSON
    const nonOwnerToken = await signJwt(
      key.privateKey,
      { alg: "RS256", kid: "kid-1" },
      {
        sub: "user-2",
        email: "stranger@example.com",
        iss: "https://slothwrk.cloudflareaccess.com",
        aud: ["aud-polishd-hub"],
        exp: nowSec + 300,
      },
    );
    const nonOwner = await requireOwner(
      new Request("https://polishd.test/api/apps", {
        headers: { "cf-access-jwt-assertion": nonOwnerToken },
      }),
      env,
      { jwksFetcher, nowSec },
    );
    expect(nonOwner).toBeInstanceOf(Response);
    expect((nonOwner as Response).status).toBe(403);

    // CSRF header: GET allowed without header, POST requires X-Polishd-Request: 1
    expect(requireMutationHeaders(new Request("https://polishd.test/api/apps", { method: "GET" }))).toBeNull();
    const postMissing = requireMutationHeaders(
      new Request("https://polishd.test/api/apps", { method: "POST" }),
    );
    expect(postMissing).toBeInstanceOf(Response);
    expect(postMissing?.status).toBe(403);
    expect(
      requireMutationHeaders(
        new Request("https://polishd.test/api/apps", {
          method: "POST",
          headers: { "x-polishd-request": "1" },
        }),
      ),
    ).toBeNull();
  });
});
