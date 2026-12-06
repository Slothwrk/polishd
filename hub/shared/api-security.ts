import {
  verifyAccessJwt,
  type AccessAuthEnv,
  type AccessIdentity,
  type VerifyAccessOptions,
} from "./access-jwt";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function parseOwnerEmails(raw?: string): Set<string> {
  const out = new Set<string>();
  if (!raw) return out;
  for (const part of raw.split(",")) {
    const email = part.trim().toLowerCase();
    if (email) out.add(email);
  }
  return out;
}

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export async function requireOwner(
  request: Request,
  env: AccessAuthEnv,
  opts: VerifyAccessOptions = {},
): Promise<AccessIdentity | Response> {
  const identity = await verifyAccessJwt(request, env, opts);
  if (!identity) {
    return jsonResponse({ ok: false, reason: "unauthorized" }, 401);
  }
  const owners = parseOwnerEmails(env.OWNER_EMAILS);
  if (!owners.has(identity.email.toLowerCase())) {
    return jsonResponse({ ok: false, reason: "forbidden" }, 403);
  }
  return identity;
}

export function requireMutationHeaders(request: Request): Response | null {
  if (SAFE_METHODS.has(request.method.toUpperCase())) {
    return null;
  }
  if (request.headers.get("x-polishd-request") !== "1") {
    return jsonResponse({ ok: false, reason: "missing_csrf_header" }, 403);
  }
  return null;
}
