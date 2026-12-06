/**
 * Polishd — ingest (server only).
 *
 * Validates and sanitizes an inbound batch, then hands clean events to the
 * store. The session id is taken from the request's cookie, never from the
 * body, so events are always attributed to the bearer of the cookie.
 */
import {
  defaultPolishdConfig,
  isDashboardPath,
  resolveDashboardRoute,
  type PolishdConfig,
} from "../config";
import { sanitizeBuild } from "../shared/build";
import { foldNoSessionDrop, parseNoSessionRecord } from "../shared/capture-status";
import {
  MAX_EVENTS_PER_BATCH,
  plausibleTs,
  sanitizeClientEvent,
} from "../shared/event-sanitize";
import type { PolishdEvent } from "../shared/types";
import { resolveServerBuild } from "./build";
import { getMeta, insertEvents, setMeta } from "./store";

export { plausibleTs };

/**
 * Beacons dropped for want of a session cookie, recorded in `polishd_meta`.
 *
 * The shipped route mints a session for a batch without one (route.ts), so it
 * never lands here; a drop now means a host's own handler called
 * {@link ingest} with no session. Before that, the route relied on a proxy to
 * mint the cookie and dropped every batch when it wasn't running, and records
 * from then still read the same way. Left uncounted this is the worst failure
 * mode in the package: ingest returns `ok: true` with HTTP 200, the client
 * cannot read the reason (`sendBeacon` has no response), and the only symptom
 * is an empty dashboard with nothing anywhere pointing at the cause. Counting
 * it is what lets the dashboard say so out loud.
 */
export const NO_SESSION_META_KEY = "no_session_rejects";

/**
 * `doctor --url` proves the write path end to end, and it is routinely pointed
 * at a production origin. Storing its test event there put a fake page and a
 * fake session into the owner's real numbers, so a probe is answered with a
 * write to `polishd_meta` instead: the same backend, nothing in `events`.
 *
 * Doctors before this sent a lone page view to {@link DOCTOR_PROBE_PATH}
 * rather than `probe: true`; that batch is recognised as a probe too, so an
 * older CLI pointed at a newer site no longer pollutes it either.
 */
export const DOCTOR_PROBE_META_KEY = "doctor_probe";
export const DOCTOR_PROBE_PATH = "/__polishd_doctor";

export function isDoctorProbe(b: { events?: unknown; probe?: unknown } | null): boolean {
  if (b?.probe === true) return true;
  const events = b?.events;
  return (
    Array.isArray(events) &&
    events.length > 0 &&
    events.every((e) => (e as { path?: unknown } | null)?.path === DOCTOR_PROBE_PATH)
  );
}

/** Re-exported so callers keep importing the record shape from ingest. */
export type { NoSessionRecord } from "../shared/capture-status";

// When no batch can get a session, *every* beacon is rejected, so writing
// per rejection would answer a diagnostic with a write storm. Collapse them
// instead: count in memory, persist at most once a minute.
//
// The in-memory half of that only works while the module stays alive. On
// serverless every cold start resets it, so sparse traffic — scattered bot
// POSTs, exactly the noise the throttle exists to absorb — used to persist
// roughly 1:1. The stored `lastAt` is the half that survives, so it gates the
// write too: a fresh instance reads what the last one wrote and stays quiet
// if the minute isn't up. Its own tally is then lost with the instance, which
// is the right trade — this counter is a health signal, not an audit log, and
// under-reporting scattered noise is the behaviour that was intended all
// along. Genuinely broken wiring still writes every minute, and the
// dashboard's real evidence there is that nothing is being stored at all.
const RECORD_INTERVAL_MS = 60_000;
let lastPersistedAt = 0;
let unpersisted = 0;

async function recordNoSession(): Promise<void> {
  unpersisted++;
  const now = Date.now();
  if (now - lastPersistedAt < RECORD_INTERVAL_MS) return;
  lastPersistedAt = now;
  const batch = unpersisted;
  unpersisted = 0;
  try {
    const prev = parseNoSessionRecord(await getMeta(NO_SESSION_META_KEY));
    if (prev && now - prev.lastAt < RECORD_INTERVAL_MS) {
      // Another invocation (or this one) wrote inside the minute. Hand the
      // tally back so a warm instance folds it into the next write.
      unpersisted += batch;
      return;
    }
    await setMeta(NO_SESSION_META_KEY, JSON.stringify(foldNoSessionDrop(prev, now, batch)));
  } catch {
    // Diagnostics must never take ingest down with them. A store that can't
    // record the rejection still returns a clean result to the beacon.
  }
}

export interface IngestResult {
  ok: boolean;
  stored: number;
  reason?: string;
}

/**
 * Pull the anonymous session id from the cookie. Returns null when it is
 * absent or unusable, which is the route's cue to mint one.
 */
export function sessionIdFromCookie(cookieValue: string | undefined): string | null {
  return cookieValue && cookieValue.length <= 64 ? cookieValue : null;
}

/**
 * Ingest a raw request body. `cookieValue` is the session id: the session
 * cookie's value, or the id the route has just minted for a batch without one.
 *
 * `config` carries the host app's overrides (the route handler forwards what it
 * was built with) so `enabled` and `dashboardRoute` mean the same thing here as
 * they do in the browser. It falls back to the defaults when omitted.
 */
export async function ingest(
  body: unknown,
  cookieValue: string | undefined,
  config: Partial<PolishdConfig> = {},
): Promise<IngestResult> {
  const cfg = { ...defaultPolishdConfig, ...config };
  // The host's explicit route wins; otherwise consult the registered route /
  // POLISHD_DASHBOARD_ROUTE, so a dashboard moved off /polishd is still
  // excluded even when the route handler wasn't handed a config object.
  const dashboardRoute = resolveDashboardRoute(config.dashboardRoute);
  const sessionId = sessionIdFromCookie(cookieValue);
  if (!sessionId) {
    await recordNoSession();
    return { ok: true, stored: 0, reason: "no_session" };
  }
  if (!cfg.enabled) return { ok: true, stored: 0, reason: "disabled" };

  const b = body as { events?: unknown; build?: unknown; probe?: unknown } | null;
  if (isDoctorProbe(b)) {
    const written = await setMeta(DOCTOR_PROBE_META_KEY, String(Date.now()));
    return { ok: true, stored: 0, reason: written ? "probe" : "probe_unwritable" };
  }
  const rawEvents = b?.events;
  if (!Array.isArray(rawEvents)) return { ok: false, stored: 0, reason: "no_events" };

  // The client already drops the dashboard's own traffic; this is the copy of
  // that rule that actually holds, since the endpoint is a public POST and a
  // cached client bundle can lag a config change by a full session.
  const events = rawEvents
    .slice(0, MAX_EVENTS_PER_BATCH)
    .map((raw) => sanitizeClientEvent(raw))
    .filter((e): e is PolishdEvent => e !== null && !isDashboardPath(e.path, dashboardRoute));

  // The build the page was served from, as the client reports it — it knows
  // which bundle it is, where the server can only say which one it deploys.
  // A batch without one takes the server's build, so events are still placed
  // in a build on hosts that never set a public variable for the client.
  const build = sanitizeBuild(b?.build) ?? (await resolveServerBuild());

  const stored = await insertEvents(sessionId, events, { build });
  return { ok: true, stored };
}
