import { describe, expect, test } from "vitest";
import { HUB_MAX_BODY_BYTES, HUB_PROTOCOL_VERSION, parseHubBatch } from "../shared/protocol";

describe("parseHubBatch", () => {
  const now = Date.UTC(2026, 11, 6, 12, 0, 0);

  test("accepts a valid v1 batch and strips forged tenant fields and query strings", () => {
    const result = parseHubBatch(
      {
        v: HUB_PROTOCOL_VERSION,
        batch_id: "550e8400-e29b-41d4-a716-446655440000",
        session_id: "sess_123-abc",
        build: "abc1234",
        sent_at: now - 500,
        app_id: "forged-app",
        tenant_id: "forged-tenant",
        account: "forged-account",
        project: "forged-project",
        events: [
          {
            type: "page_view",
            ts: now - 500,
            path: "/pricing?utm_token=secret#top",
          },
        ],
      },
      now,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.batch.v).toBe(1);
    expect(result.batch.batch_id).toBe("550e8400-e29b-41d4-a716-446655440000");
    expect(result.batch.session_id).toBe("sess_123-abc");
    expect(result.batch.build).toBe("abc1234");
    expect(result.batch.events).toHaveLength(1);
    expect(result.batch.events[0]?.path).toBe("/pricing");
    expect("app_id" in result.batch).toBe(false);
    expect("tenant_id" in result.batch).toBe(false);
    expect("account" in result.batch).toBe(false);
    expect("project" in result.batch).toBe(false);
  });

  test("rejects bad shapes, versions, batch_id, session_id, and empty events", () => {
    expect(parseHubBatch(null, now)).toEqual({ ok: false, reason: "bad_json_shape" });
    expect(parseHubBatch([], now)).toEqual({ ok: false, reason: "bad_json_shape" });
    expect(parseHubBatch({ v: 2 }, now)).toEqual({ ok: false, reason: "bad_version" });
    expect(parseHubBatch({ v: 1, batch_id: "", session_id: "s1", events: [] }, now)).toEqual({
      ok: false,
      reason: "bad_batch_id",
    });
    expect(parseHubBatch({ v: 1, batch_id: "b 1", session_id: "s1", events: [] }, now)).toEqual({
      ok: false,
      reason: "bad_batch_id",
    });
    expect(parseHubBatch({ v: 1, batch_id: "b1", session_id: "", events: [] }, now)).toEqual({
      ok: false,
      reason: "bad_session_id",
    });
    expect(parseHubBatch({ v: 1, batch_id: "b1", session_id: "s1", events: [] }, now)).toEqual({
      ok: false,
      reason: "no_events",
    });
    expect(
      parseHubBatch(
        { v: 1, batch_id: "b1", session_id: "s1", events: [{ type: "invalid", path: "/" }] },
        now,
      ),
    ).toEqual({ ok: false, reason: "no_events" });
  });

  test("exports 256 KiB max body constant", () => {
    expect(HUB_MAX_BODY_BYTES).toBe(256 * 1024);
  });
});
