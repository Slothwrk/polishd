/**
 * Polishd — server-to-server Hub forwarding mode.
 *
 * When a host app runs in hub mode (`POLISHD_HUB_URL` + `POLISHD_HUB_INGEST_KEY`,
 * and not disabled via `POLISHD_MODE=embedded` or `POLISHD_HUB_ENABLED=false`),
 * `/api/polishd` forwards sanitized batches to the central Polishd Hub instead
 * of opening a local SQLite/Postgres store.
 */
import { sanitizeBuild } from "../shared/build";
import { resolveServerBuild } from "./build";

export const HUB_FORWARD_MAX_BODY_BYTES = 256 * 1024;
const DEFAULT_TIMEOUT_MS = 2500;
const MAX_TIMEOUT_MS = 5000;
const MIN_TIMEOUT_MS = 100;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export interface HubForwardConfig {
  url: string;
  key: string;
  timeoutMs: number;
  dashboardUrl?: string;
}

function isAllowedHubUrl(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol === "https:") {
    return rawUrl.replace(/\/+$/, "");
  }
  if (
    parsed.protocol === "http:" &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "[::1]")
  ) {
    return rawUrl.replace(/\/+$/, "");
  }
  return null;
}

export function resolveHubForwardConfig(
  envLike: Record<string, string | undefined> = process.env,
): HubForwardConfig | null {
  const mode = envLike.POLISHD_MODE?.trim().toLowerCase();
  if (mode === "embedded") return null;

  const enabled = envLike.POLISHD_HUB_ENABLED?.trim().toLowerCase();
  if (enabled === "false" || enabled === "0") return null;

  const rawUrl = envLike.POLISHD_HUB_URL?.trim();
  const key = envLike.POLISHD_HUB_INGEST_KEY?.trim();
  if (!rawUrl || !key) return null;

  const url = isAllowedHubUrl(rawUrl);
  if (!url) return null;
  const parsedTimeout = Number(envLike.POLISHD_HUB_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(parsedTimeout)
    ? Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(parsedTimeout)))
    : DEFAULT_TIMEOUT_MS;

  const dashboardUrl = envLike.POLISHD_HUB_DASHBOARD_URL?.trim() || undefined;

  return { url, key, timeoutMs, ...(dashboardUrl ? { dashboardUrl } : {}) };
}

function resolveBatchId(raw: unknown): string {
  if (typeof raw === "string" && ID_RE.test(raw)) return raw;
  return crypto.randomUUID();
}

export async function forwardBatchToHub(
  body: unknown,
  sessionId: string,
  cfg: HubForwardConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; status: number; duplicate?: boolean; stored?: number }> {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const events = Array.isArray(b.events) ? b.events : [];
  if (events.length === 0) {
    return { ok: false, status: 400 };
  }

  const build = sanitizeBuild(b.build) ?? (await resolveServerBuild()) ?? null;
  const canonical = {
    v: 1 as const,
    batch_id: resolveBatchId(b.batch_id),
    session_id: sessionId,
    build,
    sent_at: Date.now(),
    events,
  };

  const payload = JSON.stringify(canonical);
  if (new TextEncoder().encode(payload).byteLength > HUB_FORWARD_MAX_BODY_BYTES) {
    return { ok: false, status: 413 };
  }

  try {
    const res = await fetchImpl(`${cfg.url}/v1/ingest`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${cfg.key}`,
        "x-polishd-protocol": "1",
      },
      body: payload,
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });

    if (res.status === 202) {
      let stored = events.length;
      try {
        const json = (await res.json()) as { stored?: unknown };
        if (typeof json.stored === "number") stored = json.stored;
      } catch {
        // Accept 202 even if body is empty.
      }
      return { ok: true, status: 202, stored };
    }

    if (res.status === 200) {
      return { ok: true, status: 200, duplicate: true, stored: 0 };
    }

    return { ok: false, status: res.status };
  } catch {
    return { ok: false, status: 0 };
  }
}

export async function forwardProbeToHub(
  cfg: HubForwardConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; status: number }> {
  try {
    const res = await fetchImpl(`${cfg.url}/v1/probe`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${cfg.key}`,
        "x-polishd-protocol": "1",
      },
      body: "{}",
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    return { ok: res.ok, status: res.status };
  } catch {
    return { ok: false, status: 0 };
  }
}
