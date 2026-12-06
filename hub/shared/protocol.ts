import { sanitizeBuild } from "../../src/shared/build";
import { plausibleTs, sanitizeEventBatch } from "../../src/shared/event-sanitize";
import type { PolishdEvent } from "../../src/shared/types";

export const HUB_PROTOCOL_VERSION = 1 as const;
export const HUB_MAX_BODY_BYTES = 256 * 1024;

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export interface HubBatch {
  v: 1;
  batch_id: string;
  session_id: string;
  build?: string | null;
  sent_at: number;
  events: PolishdEvent[];
}

export type ParseHubBatchResult =
  | { ok: true; batch: HubBatch }
  | {
      ok: false;
      reason: "bad_json_shape" | "bad_version" | "bad_batch_id" | "bad_session_id" | "no_events";
    };

/**
 * Parse and sanitize an inbound Hub v1 ingest payload.
 *
 * Explicitly ignores and strips any caller-supplied tenant identifiers
 * (`app_id`, `tenant_id`, `account`, `project`, etc.). Tenant identity comes
 * strictly from the authenticated ingest key.
 */
export function parseHubBatch(raw: unknown, now: number = Date.now()): ParseHubBatchResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, reason: "bad_json_shape" };
  }
  const obj = raw as Record<string, unknown>;

  if (obj.v !== HUB_PROTOCOL_VERSION) {
    return { ok: false, reason: "bad_version" };
  }

  if (typeof obj.batch_id !== "string" || !ID_RE.test(obj.batch_id)) {
    return { ok: false, reason: "bad_batch_id" };
  }

  if (typeof obj.session_id !== "string" || !ID_RE.test(obj.session_id)) {
    return { ok: false, reason: "bad_session_id" };
  }

  if (!Array.isArray(obj.events)) {
    return { ok: false, reason: "no_events" };
  }

  const events = sanitizeEventBatch(obj.events, now);
  if (events.length === 0) {
    return { ok: false, reason: "no_events" };
  }

  const sentAt = plausibleTs(obj.sent_at, now);
  const build = sanitizeBuild(obj.build) ?? null;

  return {
    ok: true,
    batch: {
      v: HUB_PROTOCOL_VERSION,
      batch_id: obj.batch_id,
      session_id: obj.session_id,
      build,
      sent_at: sentAt,
      events,
    },
  };
}
