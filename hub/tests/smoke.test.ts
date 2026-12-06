import { env } from "cloudflare:workers";
import { describe, expect, test } from "vitest";
import dashboardWorker from "../worker/dashboard";
import ingestWorker from "../worker/ingest";
import { dispatchWorker } from "./helpers";

describe("hub worker health endpoints", () => {
  test("ingest health is available without auth", async () => {
    const res = await dispatchWorker(
      ingestWorker,
      new Request("https://ingest.test/health"),
      env as IngestEnv,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, service: "polishd-hub-ingest" });
  });

  test("dashboard health is available without auth", async () => {
    const res = await dispatchWorker(
      dashboardWorker,
      new Request("https://dashboard.test/health"),
      env as unknown as DashboardEnv,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, service: "polishd-hub-dashboard" });
  });
});
