export interface GeneratedIngestKey {
  plaintext: string;
  prefix: string;
  sha256Hex: string;
}

const KEY_PREFIX_LITERAL = "plh_";
const KEY_PREFIX_LEN = 12;

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

export function keyPrefix(plaintext: string): string {
  return plaintext.slice(0, KEY_PREFIX_LEN);
}

export async function hashIngestKey(plaintext: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(plaintext));
  return bytesToHex(new Uint8Array(digest));
}

export async function generateIngestKey(): Promise<GeneratedIngestKey> {
  const random = crypto.getRandomValues(new Uint8Array(32));
  const plaintext = `${KEY_PREFIX_LITERAL}${bytesToHex(random)}`;
  const sha256Hex = await hashIngestKey(plaintext);
  return {
    plaintext,
    prefix: keyPrefix(plaintext),
    sha256Hex,
  };
}

/**
 * Constant-time comparison for equal-length hex digests.
 * Still performs a full loop on length mismatch so timing does not leak prefix matches.
 */
export function constantTimeEqualHex(a: string, b: string): boolean {
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}
