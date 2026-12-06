import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { getAiRun, runAiReview, type AiReviewQueueMessage } from "../shared/ai";
import { applyInitialSchema } from "../shared/db";
import { createAppsRepo } from "../shared/repositories/apps";
import { processHubJobMessage } from "../worker/jobs-consumer";

describe("opt-in AI review integration", () => {
  beforeEach(async () => {
    await applyInitialSchema(env.DB);
  });

  it("returns 403 when AI is disabled or API key is missing", async () => {
    const apps = createAppsRepo(env.DB);
    const app = await apps.create({
      slug: "ai-off",
      name: "AI Off",
      origins: ["https://ai.example.com"],
    });
    const fakeQueue = { send: async () => {} } as unknown as Queue;

    await expect(
      runAiReview({ DB: env.DB, JOBS_QUEUE: fakeQueue }, app.id, "owner@example.com"),
    ).rejects.toMatchObject({ status: 403, reason: "ai_disabled" });
  });

  it("queues AI run, executes via jobs-consumer, isolates cross-app reads, and never leaks secrets", async () => {
    const apps = createAppsRepo(env.DB);
    const appA = await apps.create({
      slug: "ai-a",
      name: "AI A",
      origins: ["https://a.example.com"],
      settings: { aiEnabled: true },
    });
    const appB = await apps.create({
      slug: "ai-b",
      name: "AI B",
      origins: ["https://b.example.com"],
    });

    const sent: AiReviewQueueMessage[] = [];
    const fakeQueue = {
      send: async (msg: AiReviewQueueMessage) => {
        sent.push(msg);
      },
    } as unknown as Queue;

    const { runId } = await runAiReview(
      { DB: env.DB, JOBS_QUEUE: fakeQueue, AI_API_KEY: "gemini-secret-key" },
      appA.id,
      "owner@example.com",
      { scope: "7d" },
    );
    expect(sent).toHaveLength(1);

    let capturedBody = "";
    const fakeFetch: typeof fetch = async (_url, init) => {
      capturedBody = String(init?.body ?? "");
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: "Reduce rage clicks on /" }] } }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    await processHubJobMessage(
      sent[0]!,
      {
        DB: env.DB,
        BUCKET: env.BUCKET,
        JOBS_QUEUE: fakeQueue,
        AI_API_KEY: "gemini-secret-key",
      },
      fakeFetch,
    );

    expect(capturedBody).not.toContain("gemini-secret-key");
    const runA = await getAiRun({ DB: env.DB }, appA.id, runId);
    expect(runA?.status).toBe("completed");
    expect(JSON.stringify(runA?.output)).toContain("Reduce rage clicks");

    const crossApp = await getAiRun({ DB: env.DB }, appB.id, runId);
    expect(crossApp).toBeNull();
  });
});
