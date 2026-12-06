import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  MAX_DESIGN_PAYLOAD_LEN,
  MAX_EVENTS_PER_BATCH,
  MAX_META_VALUE_LEN,
  MAX_PATH_LEN,
  MAX_SELECTOR_LEN,
  MAX_TEXT_LEN,
  sanitizeClientEvent,
  sanitizeEventBatch,
  sanitizeStoredPath,
} from "./event-sanitize";

describe("sanitizeStoredPath", () => {
  test("strips query strings and fragments", () => {
    assert.equal(sanitizeStoredPath("/billing?token=secret#frag"), "/billing");
    assert.equal(sanitizeStoredPath("/docs#section-2?foo=bar"), "/docs");
    assert.equal(sanitizeStoredPath("?only=query"), "/");
    assert.equal(sanitizeStoredPath("#only-hash"), "/");
    assert.equal(sanitizeStoredPath(""), "/");
    assert.equal(sanitizeStoredPath("pricing?plan=pro"), "/pricing");
  });

  test("clamps path length to MAX_PATH_LEN", () => {
    const longPath = "/" + "a".repeat(MAX_PATH_LEN + 100);
    const out = sanitizeStoredPath(longPath);
    assert.equal(out.length, MAX_PATH_LEN);
    assert.ok(out.startsWith("/"));
  });
});

describe("sanitizeClientEvent", () => {
  const now = Date.UTC(2026, 5, 1, 12, 0, 0);

  test("drops invalid event types and non-objects", () => {
    assert.equal(sanitizeClientEvent(null, now), null);
    assert.equal(sanitizeClientEvent("page_view", now), null);
    assert.equal(sanitizeClientEvent({ type: "unknown_type", path: "/" }, now), null);
    assert.equal(sanitizeClientEvent({ type: "text_click", path: "/" }, now), null);
  });

  test("strips query/fragment and clamps selector, text, and meta strings", () => {
    const clean = sanitizeClientEvent(
      {
        type: "click",
        ts: now - 1000,
        path: "/checkout?card=4242#pay",
        selector: "button." + "x".repeat(MAX_SELECTOR_LEN + 50),
        text: "  " + "a".repeat(MAX_TEXT_LEN + 40) + "  ",
        meta: {
          note: "z".repeat(MAX_META_VALUE_LEN + 100),
          [("k".repeat(41))]: "ignored",
          ok: true,
        },
      },
      now,
    );
    assert.ok(clean);
    assert.equal(clean.path, "/checkout");
    assert.equal(clean.selector?.length, MAX_SELECTOR_LEN);
    assert.equal(clean.text?.length, MAX_TEXT_LEN);
    assert.equal((clean.meta?.note as string).length, MAX_META_VALUE_LEN);
    assert.equal(clean.meta?.ok, true);
    assert.equal(Object.keys(clean.meta ?? {}).length, 2);
  });

  test("allows design_scan meta.payload up to MAX_DESIGN_PAYLOAD_LEN", () => {
    const payload = "p".repeat(MAX_DESIGN_PAYLOAD_LEN + 500);
    const clean = sanitizeClientEvent(
      {
        type: "design_scan",
        ts: now,
        path: "/home?debug=1",
        meta: { payload, other: "o".repeat(600) },
      },
      now,
    );
    assert.ok(clean);
    assert.equal(clean.path, "/home");
    assert.equal((clean.meta?.payload as string).length, MAX_DESIGN_PAYLOAD_LEN);
    assert.equal((clean.meta?.other as string).length, MAX_META_VALUE_LEN);
  });

  test("caps batch size to MAX_EVENTS_PER_BATCH", () => {
    const raw = Array.from({ length: MAX_EVENTS_PER_BATCH + 25 }, (_, i) => ({
      type: "page_view",
      ts: now + i,
      path: `/p/${i}`,
    }));
    const batch = sanitizeEventBatch(raw, now);
    assert.equal(batch.length, MAX_EVENTS_PER_BATCH);
  });
});
