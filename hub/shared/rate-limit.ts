/**
 * Thin wrapper over native Cloudflare Workers Rate Limiting bindings.
 */
export async function checkRateLimit(
  limiter: RateLimit | undefined,
  key: string,
): Promise<boolean> {
  if (!limiter) return true;
  const outcome = await limiter.limit({ key });
  return outcome.success;
}
