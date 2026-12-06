/**
 * Polishd — shared event sanitization (runtime-agnostic).
 *
 * Used by both the host-app embedded ingest (`src/server/ingest.ts`) and the
 * Cloudflare Workers Hub (`hub/shared/protocol.ts`) so validation, clamping,
 * and privacy stripping stay identical across modes.
 */
import { normalizeLabel, reclassifiedClickType } from "./text-signals";
import { CLIENT_EVENT_TYPES, type PolishdEvent } from "./types";

export const MAX_EVENTS_PER_BATCH = 200;
export const MAX_TEXT_LEN = 120;
export const MAX_SELECTOR_LEN = 300;
export const MAX_PATH_LEN = 512;
export const MAX_META_VALUE_LEN = 500;
export const MAX_DESIGN_PAYLOAD_LEN = 32_000;

const MIN_EVENT_TS = Date.UTC(2020, 0, 1);
const MAX_EVENT_TS_AHEAD_MS = 24 * 60 * 60 * 1000;

/** The client's timestamp when it is plausible, the server's otherwise. */
export function plausibleTs(raw: unknown, now: number = Date.now()): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return now;
  return raw >= MIN_EVENT_TS && raw <= now + MAX_EVENT_TS_AHEAD_MS ? raw : now;
}

/**
 * Strip query strings and URL fragments from a stored path and clamp its
 * length. Prevents tokens, PII, or secrets in query params/hashes from ever
 * reaching analytics storage.
 */
export function sanitizeStoredPath(rawPath: string): string {
  const qIdx = rawPath.indexOf("?");
  const hIdx = rawPath.indexOf("#");
  let cut = rawPath.length;
  if (qIdx !== -1 && qIdx < cut) cut = qIdx;
  if (hIdx !== -1 && hIdx < cut) cut = hIdx;
  const trimmed = rawPath.slice(0, cut).trim();
  if (!trimmed) return "/";
  const normalized = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return normalized.slice(0, MAX_PATH_LEN);
}

/** Validate + clamp a single raw event. Returns null to drop it. */
export function sanitizeClientEvent(raw: unknown, now: number = Date.now()): PolishdEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const e = raw as Record<string, unknown>;

  const type = e.type;
  if (typeof type !== "string" || !CLIENT_EVENT_TYPES.has(type as PolishdEvent["type"])) {
    return null;
  }
  const ts = plausibleTs(e.ts, now);
  const path = typeof e.path === "string" ? sanitizeStoredPath(e.path) : "/";

  const out: PolishdEvent = { type: type as PolishdEvent["type"], ts, path };

  if (typeof e.selector === "string") out.selector = e.selector.slice(0, MAX_SELECTOR_LEN);
  if (typeof e.component === "string") out.component = e.component.slice(0, 80);
  if (typeof e.text === "string") out.text = e.text.trim().slice(0, MAX_TEXT_LEN);
  if (typeof e.value === "number" && Number.isFinite(e.value)) out.value = e.value;

  if (e.meta && typeof e.meta === "object" && !Array.isArray(e.meta)) {
    const meta: NonNullable<PolishdEvent["meta"]> = {};
    for (const [k, v] of Object.entries(e.meta as Record<string, unknown>)) {
      if (k.length > 40) continue;
      const cap =
        out.type === "design_scan" && k === "payload" ? MAX_DESIGN_PAYLOAD_LEN : MAX_META_VALUE_LEN;
      if (typeof v === "string") meta[k] = v.slice(0, cap);
      else if (typeof v === "number" || typeof v === "boolean" || v === null) meta[k] = v;
    }
    out.meta = meta;
  }

  out.type = reclassifiedClickType(out.type, out.selector, out.text) as PolishdEvent["type"];

  if (out.type === "click" || out.type === "rage_click" || out.type === "dead_click") {
    out.text = normalizeLabel(out.text);
  }

  return out;
}

/** Sanitize and cap an inbound event array to MAX_EVENTS_PER_BATCH. */
export function sanitizeEventBatch(rawEvents: unknown, now: number = Date.now()): PolishdEvent[] {
  if (!Array.isArray(rawEvents)) return [];
  const out: PolishdEvent[] = [];
  const limit = Math.min(rawEvents.length, MAX_EVENTS_PER_BATCH);
  for (let i = 0; i < limit; i++) {
    const clean = sanitizeClientEvent(rawEvents[i], now);
    if (clean !== null) out.push(clean);
  }
  return out;
}
