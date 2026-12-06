/**
 * Deterministic server-side session sampling.
 *
 * Uses SHA-256(`${appId}:${sessionId}`) so all batches for a given session
 * either pass or are sampled out consistently without browser cooperation.
 */
export async function shouldSampleSession(
  appId: string,
  sessionId: string,
  rate: number,
): Promise<boolean> {
  if (!Number.isFinite(rate) || rate >= 1) return true;
  if (rate <= 0) return false;
  const data = new TextEncoder().encode(`${appId}:${sessionId}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  const view = new DataView(digest);
  const bucket = view.getUint32(0, false) / 0x1_0000_0000;
  return bucket < rate;
}
