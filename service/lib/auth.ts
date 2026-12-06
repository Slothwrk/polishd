import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Verifies `Authorization: Bearer <secret>` against `SHOTS_SERVICE_SECRET` using
 * constant-time comparison over SHA-256 digests so token length is not leaked.
 *
 * When `secret` is unset/empty, returns `true` to preserve existing open-mode
 * deployments; when set, requires an exact Bearer match.
 */
export function verifyShotsServiceAuth(req: Request, secret: string | undefined): boolean {
  const expected = secret?.trim();
  if (!expected) return true;

  const header = req.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return false;
  const provided = header.slice("Bearer ".length).trim();
  if (!provided) return false;

  const a = createHash("sha256").update(provided).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}
