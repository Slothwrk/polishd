export interface AlertEnv {
  ALERT_WEBHOOK_URL?: string;
}

export interface AlertEvent {
  severity: "info" | "warn" | "critical";
  kind: string;
  appId?: string;
  message: string;
  meta?: Record<string, unknown>;
}

const SECRET_RE = /(plh_[0-9a-f]{8,}|Bearer\s+\S+|gh[pousr]_[A-Za-z0-9_]+|AIza[0-9A-Za-z_-]{10,}|sk-[A-Za-z0-9_-]{10,})/gi;
const FORBIDDEN_KEYS = new Set([
  "authorization",
  "cookie",
  "set-cookie",
  "cf-access-jwt-assertion",
  "plaintext",
  "secret",
  "token",
  "apiKey",
  "password",
  "rawBody",
  "events",
]);

export function redactString(input: string): string {
  return input.replace(SECRET_RE, "[REDACTED]");
}

export function redactRecord(input: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!input) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (FORBIDDEN_KEYS.has(k.toLowerCase()) || FORBIDDEN_KEYS.has(k)) {
      out[k] = "[REDACTED]";
    } else if (typeof v === "string") {
      out[k] = redactString(v);
    } else if (typeof v === "number" || typeof v === "boolean" || v === null) {
      out[k] = v;
    } else {
      out[k] = "[OMITTED]";
    }
  }
  return out;
}

export function formatStructuredLog(event: AlertEvent): string {
  return JSON.stringify({
    ts: new Date().toISOString(),
    severity: event.severity,
    kind: event.kind,
    ...(event.appId ? { appId: event.appId } : {}),
    message: redactString(event.message),
    meta: redactRecord(event.meta),
  });
}

export async function sendAlert(
  env: AlertEnv,
  event: AlertEvent,
  fetchImpl: typeof fetch = fetch,
): Promise<{ delivered: boolean; reason?: string }> {
  const url = env.ALERT_WEBHOOK_URL?.trim();
  if (!url) {
    return { delivered: false, reason: "webhook_unconfigured" };
  }
  const payload = formatStructuredLog(event);
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: payload,
  });
  return res.ok ? { delivered: true } : { delivered: false, reason: `http_${res.status}` };
}
