import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  HUB_FORWARD_MAX_BODY_BYTES,
  forwardBatchToHub,
  forwardProbeToHub,
  resolveHubForwardConfig,
} from "./hub-forward";

describe("resolveHubForwardConfig", () => {
  test("returns null when disabled by POLISHD_MODE=embedded or POLISHD_HUB_ENABLED=false", () => {
    const base = {
      POLISHD_HUB_URL: "https://ingest.polishd.example/",
      POLISHD_HUB_INGEST_KEY: "plh_" + "a".repeat(64),
    };
    assert.equal(resolveHubForwardConfig({ ...base, POLISHD_MODE: "embedded" }), null);
    assert.equal(resolveHubForwardConfig({ ...base, POLISHD_HUB_ENABLED: "false" }), null);
    assert.equal(resolveHubForwardConfig({ ...base, POLISHD_HUB_ENABLED: "0" }), null);
  });

  test("resolves url without trailing slash, clamps timeout, and includes dashboardUrl", () => {
    const cfg = resolveHubForwardConfig({
      POLISHD_MODE: "hub",
      POLISHD_HUB_URL: "https://ingest.polishd.example///",
      POLISHD_HUB_INGEST_KEY: "plh_" + "b".repeat(64),
      POLISHD_HUB_TIMEOUT_MS: "99999",
      POLISHD_HUB_DASHBOARD_URL: "https://polishd.example",
    });
    assert.deepEqual(cfg, {
      url: "https://ingest.polishd.example",
      key: "plh_" + "b".repeat(64),
      timeoutMs: 5000,
      dashboardUrl: "https://polishd.example",
    });
  });

  test("returns null when URL or key is missing", () => {
    assert.equal(resolveHubForwardConfig({ POLISHD_HUB_URL: "https://ingest.example" }), null);
    assert.equal(resolveHubForwardConfig({ POLISHD_HUB_INGEST_KEY: "plh_" + "a".repeat(64) }), null);
  });

  test("rejects plaintext http URLs except loopback for local development", () => {
    const key = "plh_" + "a".repeat(64);
    assert.equal(
      resolveHubForwardConfig({ POLISHD_HUB_URL: "http://ingest.polishd.example", POLISHD_HUB_INGEST_KEY: key }),
      null,
    );
    assert.equal(
      resolveHubForwardConfig({ POLISHD_HUB_URL: "ftp://ingest.polishd.example", POLISHD_HUB_INGEST_KEY: key }),
      null,
    );
    assert.equal(
      resolveHubForwardConfig({ POLISHD_HUB_URL: "not-a-url", POLISHD_HUB_INGEST_KEY: key }),
      null,
    );
    assert.equal(
      resolveHubForwardConfig({ POLISHD_HUB_URL: "http://localhost:8787/", POLISHD_HUB_INGEST_KEY: key })?.url,
      "http://localhost:8787",
    );
    assert.equal(
      resolveHubForwardConfig({ POLISHD_HUB_URL: "http://127.0.0.1:8787", POLISHD_HUB_INGEST_KEY: key })?.url,
      "http://127.0.0.1:8787",
    );
  });
});

describe("forwardBatchToHub", () => {
  const cfg = {
    url: "https://ingest.polishd.example",
    key: "plh_" + "c".repeat(64),
    timeoutMs: 2500,
  };

  test("sends canonical v1 batch with bearer key, protocol header, and no tenant fields", async () => {
    let seenUrl = "";
    let seenHeaders = new Headers();
    let seenBody: Record<string, unknown> = {};

    const fakeFetch: typeof fetch = async (input, init) => {
      seenUrl = String(input);
      seenHeaders = new Headers(init?.headers);
      seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ ok: true, status: "accepted", stored: 1 }), {
        status: 202,
      });
    };

    const res = await forwardBatchToHub(
      {
        batch_id: "550e8400-e29b-41d4-a716-446655440000",
        app_id: "forged",
        tenant_id: "forged",
        events: [{ type: "page_view", ts: Date.now(), path: "/home" }],
      },
      "sess_1",
      cfg,
      fakeFetch,
    );

    assert.deepEqual(res, { ok: true, status: 202, stored: 1 });
    assert.equal(seenUrl, "https://ingest.polishd.example/v1/ingest");
    assert.equal(seenHeaders.get("authorization"), `Bearer ${cfg.key}`);
    assert.equal(seenHeaders.get("x-polishd-protocol"), "1");
    assert.equal(seenBody.v, 1);
    assert.equal(seenBody.batch_id, "550e8400-e29b-41d4-a716-446655440000");
    assert.equal(seenBody.session_id, "sess_1");
    assert.equal("app_id" in seenBody, false);
    assert.equal("tenant_id" in seenBody, false);
  });

  test("treats 200 as duplicate ok, >256 KiB as 413, and network errors as status 0", async () => {
    const dup = await forwardBatchToHub(
      { events: [{ type: "page_view", ts: Date.now(), path: "/" }] },
      "sess_1",
      cfg,
      async () => new Response(JSON.stringify({ ok: true, status: "duplicate" }), { status: 200 }),
    );
    assert.deepEqual(dup, { ok: true, status: 200, duplicate: true, stored: 0 });

    const tooBig = await forwardBatchToHub(
      {
        events: [
          {
            type: "design_scan",
            ts: Date.now(),
            path: "/",
            meta: { payload: "x".repeat(HUB_FORWARD_MAX_BODY_BYTES) },
          },
        ],
      },
      "sess_1",
      cfg,
      async () => {
        throw new Error("should not fetch oversized payload");
      },
    );
    assert.deepEqual(tooBig, { ok: false, status: 413 });

    const err = await forwardBatchToHub(
      { events: [{ type: "page_view", ts: Date.now(), path: "/" }] },
      "sess_1",
      cfg,
      async () => {
        throw new Error(`network fail ${cfg.key}`);
      },
    );
    assert.deepEqual(err, { ok: false, status: 0 });
  });
});

describe("forwardProbeToHub", () => {
  test("POSTs to /v1/probe with auth header", async () => {
    const cfg = {
      url: "https://ingest.polishd.example",
      key: "plh_" + "d".repeat(64),
      timeoutMs: 2500,
    };
    let seenUrl = "";
    const res = await forwardProbeToHub(cfg, async (input) => {
      seenUrl = String(input);
      return new Response(JSON.stringify({ ok: true, status: "probe" }), { status: 200 });
    });
    assert.equal(seenUrl, "https://ingest.polishd.example/v1/probe");
    assert.deepEqual(res, { ok: true, status: 200 });
  });
});
