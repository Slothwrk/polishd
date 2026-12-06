/**
 * Keyed HMAC-SHA256 IP hashing so raw visitor/client IPs are never stored or logged.
 */
export function extractClientIp(req: Request): string {
  const cfIp = req.headers.get("CF-Connecting-IP")?.trim();
  if (cfIp) return cfIp;
  return "unknown";
}

export async function hashIp(ip: string, pepper: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(pepper),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(ip));
  const bytes = new Uint8Array(sig);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}
