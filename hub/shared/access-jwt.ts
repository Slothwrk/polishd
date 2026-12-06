/**
 * Cloudflare Access RS256 JWT validation using Web Crypto.
 *
 * Only public JWKS keys are cached at module scope (keyed by team domain);
 * never stores per-request or per-user identity state at module scope.
 */
export interface AccessIdentity {
  sub: string;
  email: string;
}

export interface AccessAuthEnv {
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUDIENCE?: string;
  OWNER_EMAILS?: string;
}

export interface VerifyAccessOptions {
  jwksFetcher?: typeof fetch;
  nowSec?: number;
}

interface JwksCacheEntry {
  keys: Map<string, CryptoKey>;
  fetchedAt: number;
  lastMissRefreshAt: number;
}

const JWKS_TTL_MS = 5 * 60_000;
const jwksCache = new Map<string, JwksCacheEntry>();

export function clearJwksCacheForTests(): void {
  jwksCache.clear();
}

function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) return null;
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  try {
    const bin = atob(padded);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function parseJsonBytes(bytes: Uint8Array): Record<string, unknown> | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function extractJwtFromRequest(request: Request): string | null {
  const headerToken = request.headers.get("cf-access-jwt-assertion")?.trim();
  if (headerToken) return headerToken;
  const cookie = request.headers.get("cookie") ?? "";
  for (const part of cookie.split(";")) {
    const [rawName, ...rest] = part.split("=");
    if (rawName?.trim() === "CF_Authorization") {
      const val = rest.join("=").trim();
      if (val) return val;
    }
  }
  return null;
}

function normalizeTeamDomain(raw: string): string | null {
  const trimmed = raw.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  if (!trimmed || !/^[a-z0-9.-]+$/i.test(trimmed)) return null;
  return trimmed.toLowerCase();
}

async function fetchJwks(
  teamDomain: string,
  fetcher: typeof fetch,
): Promise<Map<string, CryptoKey>> {
  const res = await fetcher(`https://${teamDomain}/cdn-cgi/access/certs`, {
    headers: { accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`jwks_fetch_failed:${res.status}`);
  }
  const body = (await res.json()) as { keys?: JsonWebKey[] };
  const map = new Map<string, CryptoKey>();
  if (!Array.isArray(body?.keys)) return map;
  for (const jwk of body.keys) {
    const kid = (jwk as JsonWebKey & { kid?: unknown }).kid;
    if (typeof kid !== "string" || !kid) continue;
    if (jwk.kty !== "RSA") continue;
    try {
      const key = await crypto.subtle.importKey(
        "jwk",
        jwk,
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"],
      );
      map.set(kid, key);
    } catch {
      // Skip malformed JWK entries without poisoning other valid keys.
    }
  }
  return map;
}

const JWKS_MISS_REFRESH_COOLDOWN_MS = 60_000;

async function resolvePublicKey(
  teamDomain: string,
  kid: string,
  fetcher: typeof fetch,
  nowMs: number,
): Promise<CryptoKey | null> {
  const cached = jwksCache.get(teamDomain);
  const isMissRefresh = Boolean(cached && nowMs - cached.fetchedAt < JWKS_TTL_MS);
  if (cached && isMissRefresh) {
    const hit = cached.keys.get(kid);
    if (hit) return hit;
    if (cached.lastMissRefreshAt > 0 && nowMs - cached.lastMissRefreshAt < JWKS_MISS_REFRESH_COOLDOWN_MS) {
      return null;
    }
  }
  try {
    const fresh = await fetchJwks(teamDomain, fetcher);
    jwksCache.set(teamDomain, {
      keys: fresh,
      fetchedAt: nowMs,
      lastMissRefreshAt: isMissRefresh ? nowMs : 0,
    });
    return fresh.get(kid) ?? null;
  } catch {
    return null;
  }
}

export async function verifyAccessJwt(
  request: Request,
  env: AccessAuthEnv,
  opts: VerifyAccessOptions = {},
): Promise<AccessIdentity | null> {
  const teamDomain = env.ACCESS_TEAM_DOMAIN ? normalizeTeamDomain(env.ACCESS_TEAM_DOMAIN) : null;
  const expectedAud = env.ACCESS_AUDIENCE?.trim();
  if (!teamDomain || !expectedAud) return null;

  const token = extractJwtFromRequest(request);
  if (!token) return null;

  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];

  const headerBytes = base64UrlToBytes(headerB64);
  const payloadBytes = base64UrlToBytes(payloadB64);
  const sigBytes = base64UrlToBytes(sigB64);
  if (!headerBytes || !payloadBytes || !sigBytes) return null;

  const header = parseJsonBytes(headerBytes);
  const payload = parseJsonBytes(payloadBytes);
  if (!header || !payload) return null;

  if (header.alg !== "RS256") return null;
  if (typeof header.kid !== "string" || header.kid.length === 0) return null;

  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const exp = payload.exp;
  if (typeof exp !== "number" || !Number.isFinite(exp) || nowSec >= exp) return null;

  if (payload.nbf !== undefined) {
    if (typeof payload.nbf !== "number" || !Number.isFinite(payload.nbf) || nowSec < payload.nbf) {
      return null;
    }
  }

  const expectedIss = `https://${teamDomain}`;
  if (payload.iss !== expectedIss) return null;

  const aud = payload.aud;
  const audMatches = Array.isArray(aud)
    ? aud.includes(expectedAud)
    : typeof aud === "string" && aud === expectedAud;
  if (!audMatches) return null;

  const sub = typeof payload.sub === "string" ? payload.sub.trim() : "";
  const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
  if (!sub || !email) return null;

  const pubKey = await resolvePublicKey(
    teamDomain,
    header.kid,
    opts.jwksFetcher ?? fetch,
    nowSec * 1000,
  );
  if (!pubKey) return null;

  const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    pubKey,
    sigBytes,
    signingInput,
  );
  if (!valid) return null;

  return { sub, email };
}
