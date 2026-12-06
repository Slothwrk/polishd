/**
 * Polishd — shared event schema.
 *
 * This module is the single source of truth for the shape of every behavioral
 * signal Polishd captures. It is imported by the client capture layer, the
 * ingest route, and the dashboard queries, so it must stay dependency-free and
 * runtime-agnostic (no Node, no DOM types beyond primitives).
 *
 * Designed for clean extraction into `@slothwrk/polishd` — nothing here knows about
 * the host notes app.
 */

/** Every kind of signal we capture. Ordered roughly by synthesis value. */
export type PolishdEventType =
  | "page_view" // a route was viewed (initial load or soft navigation)
  | "click" // a normal click on an element
  | "rage_click" // 3+ rapid clicks on the same element (frustration; text-selection bursts excluded)
  | "dead_click" // a click on a non-control, non-text element that drew no response within ~1s (confusion)
  | "scroll_depth" // max scroll reached on a page before leaving it (only pages tall enough to scroll)
  | "viewport" // device/viewport size sampled once at session start
  | "web_vital" // a Core Web Vital sample (LCP, CLS, INP)
  | "hover" // pointer dwell on an explicitly tracked component; value = ms
  | "component_view" // time a PolishdMonitor component spent in the viewport; value = ms
  | "mount" // a content-tracked PolishdMonitor component was rendered (mounted)
  | "session_end" // the session's last page was unloaded
  // Server-assigned only, never sent by a client: a historical dead/rage click
  // retyped by the one-time reclassification because it landed on text
  // (reading, not friction). Kept in the table, counted by no aggregate.
  | "text_click"
  | "design_scan"; // one page's rendered design metrics (fonts, colors, radii, spacing)

/**
 * A single captured event. The client sends these without a session id; the
 * ingest layer attaches `session_id` server-side from the signed cookie, so a
 * client can never spoof another session.
 */
export interface PolishdEvent {
  type: PolishdEventType;
  /** Client clock, ms since epoch. Used for ordering and rage-click windows. */
  ts: number;
  /** Pathname the event occurred on, e.g. "/posts/my-note". No query string. */
  path: string;
  /**
   * Best-effort CSS selector path to the target element: at most four
   * levels, tag plus first plain class, stopping at an id. Stable — it depends
   * only on the element's own markup — because element stats group by it.
   */
  selector?: string;
  /** `data-component` hint, walked up from the target. Key to synthesis. */
  component?: string;
  /**
   * Short, truncated element text — labels only, never user-typed content.
   * Digit runs are folded to `#` on click events ("Show # more").
   */
  text?: string;
  /**
   * Numeric payload whose meaning depends on `type`:
   * - scroll_depth: percent 0–100
   * - web_vital: the metric value (ms, or unitless for CLS)
   * - viewport: viewport width in CSS pixels
   */
  value?: number;
  /**
   * Small, typed extras keyed by event type (e.g. vital name).
   * Every key is optional: events from older clients carry fewer of them.
   * - dead_click: `near`, the label of the control the click landed next to
   *   or inside, and `nearHandle`, that control's handle
   * - dead_click, rage_click: `handle`, a greppable path to the element
   *   (anchored at a `data-component` or id, distinctive classes) — evidence
   *   only, it can vary between clicks, so nothing groups by it
   */
  meta?: Record<string, string | number | boolean | null>;
}

/** What the client POSTs to the ingest route. */
export interface PolishdIngestBody {
  events: PolishdEvent[];
  /** Page that produced this batch, for sanity/debugging. */
  page?: string;
  /**
   * The build the page was served from — a commit sha or deployment label —
   * sent once per batch and stamped on every event in it. Absent when the
   * client bundle was built without one; ingest then falls back to the build
   * the server knows (see server/build.ts).
   */
  build?: string;
  /**
   * A session id the client proposes, one per page load. Read only when the
   * request carries no session cookie: the route then mints the session under
   * this id, so batches that leave one page before the first response lands
   * still share one session. Ignored whenever a cookie is present.
   */
  sid?: string;
  /**
   * Client-generated UUID identifying this flush batch for idempotent hub
   * deduplication across retries.
   */
  batch_id?: string;
}

/** A stored event row, as it comes back from the database. */
export interface PolishdEventRow extends PolishdEvent {
  id: number;
  session_id: string;
  /** Server receive time, ms since epoch — authoritative for retention. */
  received_at: number;
  /**
   * The build of the site this event was captured on (see
   * `PolishdIngestBody.build`). Null on rows stored before builds were
   * tracked, and wherever neither the client nor the server knew one.
   */
  build?: string;
}

/** The set of event types the client is allowed to send. */
export const CLIENT_EVENT_TYPES: ReadonlySet<PolishdEventType> = new Set<PolishdEventType>([
  "page_view",
  "click",
  "rage_click",
  "dead_click",
  "scroll_depth",
  "viewport",
  "web_vital",
  "hover",
  "component_view",
  "mount",
  "session_end",
  "design_scan",
]);

// ── Design scan payload ──────────────────────────────────────────────────────
// A `design_scan` event carries one page's rendered design metrics, sampled
// from computed styles after the page settles. The payload is a compact,
// tally-based JSON string stored in `meta.payload` (tuples, not objects, to
// keep one page under a few KB). Shared here so the client that writes it and
// the server that aggregates it can never drift.
//
// The value tuples end in an optional declaration triple — distinct
// declarations (class strings, or an unclassed element's tag path) that
// rendered the value, how many of those hand-typed it as an arbitrary value,
// and up to a few declaration ids, space-separated, `!`-prefixed when
// hand-typed. Scans from before declarations were measured stop at the count.

/** [declarations, handTyped, declarationIds] — see above. */
export type DesignDeclTail = [declarations?: number, handTyped?: number, ids?: string];
/** [family, sizePx, weight, count, sampleText, tagList, ...DesignDeclTail] */
export type DesignFontTuple = [string, number, number, number, string, string, ...DesignDeclTail];
/** [hex, count, ...DesignDeclTail] */
export type DesignColorTuple = [string, number, ...DesignDeclTail];
/** [fgHex, bgHex, count, minSizePx, boldAtMinSize(0|1)] */
export type DesignPairTuple = [string, string, number, number, 0 | 1];
/** [radiusValue, count, ...DesignDeclTail] — e.g. ["8px", 14] or ["full", 3] */
export type DesignRadiusTuple = [string, number, ...DesignDeclTail];
/** [paddingPx, count, ...DesignDeclTail] */
export type DesignPadTuple = [number, number, ...DesignDeclTail];

export interface PolishdDesignScanPayload {
  /** Payload schema version. */
  v: 1;
  /** Elements sampled on the page. */
  el: number;
  /** Typography tallies: distinct family/size/weight combinations. */
  fonts: DesignFontTuple[];
  /** Text color tallies (elements with direct text). */
  text: DesignColorTuple[];
  /** Background color tallies (non-transparent own backgrounds). */
  bg: DesignColorTuple[];
  /** Border color tallies (visible borders only). */
  border: DesignColorTuple[];
  /**
   * Background tallies on controls — buttons, links styled as them, inputs:
   * the colors a site paints its actions in. A subset of `bg`. Absent from
   * scans written before it was measured.
   */
  ctl?: DesignColorTuple[];
  /** Text-on-background pairs, for contrast checking. */
  pairs: DesignPairTuple[];
  /** Border-radius tallies (elements whose radius is visible). */
  radii: DesignRadiusTuple[];
  /** Padding tallies (per side, boxy/interactive elements only). */
  pad: DesignPadTuple[];
  /** [class strings carrying Tailwind utilities, class strings seen]. */
  tw?: [number, number];
  /** Root font size, px — the rem a framework's spacing scale is measured in. */
  rem?: number;
}
