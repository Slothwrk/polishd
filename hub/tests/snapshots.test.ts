import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { applyInitialSchema } from "../shared/db";
import { createAppsRepo } from "../shared/repositories/apps";
import {
  getSnapshotRun,
  requestSnapshots,
  SnapshotRequestError,
  type SnapshotQueueMessage,
} from "../shared/snapshots";
import { processHubJobMessage } from "../worker/jobs-consumer";

describe("queued snapshot integration", () => {
  beforeEach(async () => {
    await applyInitialSchema(env.DB);
  });

  it("rejects unregistered origins and snapshot-disabled apps", async () => {
    const apps = createAppsRepo(env.DB);
    const app = await apps.create({
      slug: "snap-app",
      name: "Snap App",
      origins: ["https://snap.example.com"],
    });
    const fakeQueue = { send: async () => {} } as unknown as Queue;

    await expect(
      requestSnapshots(
        { DB: env.DB, BUCKET: env.BUCKET, JOBS_QUEUE: fakeQueue },
        app.id,
        "owner@example.com",
        { origin: "https://evil.example.com", routes: ["/"] },
      ),
    ).rejects.toMatchObject({ status: 403, reason: "origin_not_registered" });

    await apps.update(app.id, { settings: { snapshotsEnabled: false } });
    await expect(
      requestSnapshots(
        { DB: env.DB, BUCKET: env.BUCKET, JOBS_QUEUE: fakeQueue },
        app.id,
        "owner@example.com",
        { origin: "https://snap.example.com", routes: ["/"] },
      ),
    ).rejects.toBeInstanceOf(SnapshotRequestError);
  });

  it("enqueues snapshot run, calls SHOTS_SERVICE_URL with Bearer secret, stores WebP in R2, and rejects off-origin redirects", async () => {
    const apps = createAppsRepo(env.DB);
    const app = await apps.create({
      slug: "snap-ok",
      name: "Snap OK",
      origins: ["https://snap.example.com"],
    });

    const sent: SnapshotQueueMessage[] = [];
    const fakeQueue = {
      send: async (msg: SnapshotQueueMessage) => {
        sent.push(msg);
      },
    } as unknown as Queue;

    const { runId } = await requestSnapshots(
      { DB: env.DB, BUCKET: env.BUCKET, JOBS_QUEUE: fakeQueue },
      app.id,
      "owner@example.com",
      { origin: "https://snap.example.com", routes: ["/home?token=secret", "/redirect"] },
    );

    expect(sent).toHaveLength(1);
    expect(sent[0]!.routes).toEqual(["/home", "/redirect"]);

    let seenAuth = "";
    const fakeFetch: typeof fetch = async (_url, init) => {
      const headers = new Headers(init?.headers);
      seenAuth = headers.get("authorization") ?? "";
      const body = JSON.parse(String(init?.body)) as { routes: string[] };
      if (body.routes[0] === "/redirect") {
        return new Response(
          JSON.stringify({
            shots: [
              {
                route: "/redirect?leaked=1",
                device: "desktop",
                theme: "light",
                ok: true,
                finalOrigin: "https://attacker.example.com",
                webpBase64: btoa("fake-webp"),
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          shots: [
            {
              route: "/home",
              device: "desktop",
              theme: "light",
              ok: true,
              finalOrigin: "https://snap.example.com",
              webpBase64: btoa("fake-webp"),
              width: 1280,
              height: 800,
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    await processHubJobMessage(
      sent[0]!,
      {
        DB: env.DB,
        BUCKET: env.BUCKET,
        JOBS_QUEUE: fakeQueue,
        SHOTS_SERVICE_URL: "https://shots.example.com",
        SHOTS_SERVICE_SECRET: "super-secret-shots-token",
      },
      fakeFetch,
    );

    expect(seenAuth).toBe("Bearer super-secret-shots-token");
    const status = await getSnapshotRun({ DB: env.DB }, app.id, runId);
    expect(status?.status).toBe("partial_failure");
    expect(status?.snapshots).toHaveLength(2);
    expect(status?.snapshots[0]).toMatchObject({ route: "/home", status: "completed", width: 1280 });
    expect(status?.snapshots[1]).toMatchObject({
      route: "/redirect",
      status: "failed",
      failureReason: "off_origin_redirect",
    });
    expect(JSON.stringify(status)).not.toContain("super-secret-shots-token");
    expect(JSON.stringify(status)).not.toContain("leaked=1");
  });
});
