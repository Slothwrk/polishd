import { buildRedactedAiPrompt, type AiEnv, type AiReviewQueueMessage } from "../shared/ai";
import { sendAlert, type AlertEnv } from "../shared/alerting";
import { createAppsRepo } from "../shared/repositories/apps";
import type { SnapshotEnv, SnapshotQueueMessage } from "../shared/snapshots";

export type HubJobMessage = SnapshotQueueMessage | AiReviewQueueMessage;

export interface JobsConsumerEnv extends SnapshotEnv, AiEnv, AlertEnv {}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function processSnapshotJob(
  msg: SnapshotQueueMessage,
  env: JobsConsumerEnv,
  fetchImpl: typeof fetch,
): Promise<void> {
  const now = Date.now();
  const serviceUrl = env.SHOTS_SERVICE_URL?.trim();
  const serviceSecret = env.SHOTS_SERVICE_SECRET?.trim();

  if (!serviceUrl) {
    await env.DB.prepare(
      `UPDATE snapshot_runs SET status = 'failed', completed_at = ?, error_reason = 'shots_service_unconfigured'
       WHERE id = ? AND app_id = ?`,
    )
      .bind(now, msg.runId, msg.appId)
      .run();
    return;
  }

  await env.DB.prepare(
    `UPDATE snapshot_runs SET status = 'running' WHERE id = ? AND app_id = ?`,
  )
    .bind(msg.runId, msg.appId)
    .run();

  let anyFailed = false;
  for (const route of msg.routes) {
    const cleanRoute = route.split(/[?#]/)[0] || "/";
    const headers: Record<string, string> = {
      "content-type": "application/json",
      origin: msg.origin,
    };
    if (serviceSecret) {
      headers.authorization = `Bearer ${serviceSecret}`;
    }

    const res = await fetchImpl(`${serviceUrl.replace(/\/+$/, "")}/api/v1/shoot`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        routes: [cleanRoute],
        devices: msg.devices,
        themes: msg.themes,
        find: [],
      }),
    });

    if (!res.ok) {
      anyFailed = true;
      await env.DB.prepare(
        `INSERT INTO snapshots (id, run_id, app_id, route, device, theme, status, created_at, failure_reason)
         VALUES (?, ?, ?, ?, ?, ?, 'failed', ?, ?)`,
      )
        .bind(
          `snap_${crypto.randomUUID().replace(/-/g, "")}`,
          msg.runId,
          msg.appId,
          cleanRoute,
          msg.devices[0] ?? "desktop",
          msg.themes[0] ?? "light",
          Date.now(),
          `upstream_${res.status}`,
        )
        .run();
      continue;
    }

    const body = (await res.json()) as {
      shots?: Array<{
        route?: string;
        device?: string;
        theme?: string;
        image?: { type?: string; width?: number; height?: number; data?: string };
        hash?: string;
        reason?: string;
        skipped?: string;
        finalOrigin?: string;
      }>;
    };

    for (const shot of body.shots ?? []) {
      const snapId = `snap_${crypto.randomUUID().replace(/-/g, "")}`;
      const shotRoute = (shot.route ?? cleanRoute).split(/[?#]/)[0] || "/";
      const device = shot.device ?? "desktop";
      const theme = shot.theme ?? "light";

      const isOffOrigin =
        shot.reason === "off_origin" ||
        (shot.finalOrigin && shot.finalOrigin.replace(/\/+$/, "") !== msg.origin);
      if (isOffOrigin) {
        anyFailed = true;
        await env.DB.prepare(
          `INSERT INTO snapshots (id, run_id, app_id, route, device, theme, status, created_at, failure_reason)
           VALUES (?, ?, ?, ?, ?, ?, 'failed', ?, 'off_origin_redirect')`,
        )
          .bind(snapId, msg.runId, msg.appId, shotRoute, device, theme, Date.now())
          .run();
        continue;
      }

      const b64Data = shot.image?.data;
      if (!b64Data) {
        anyFailed = true;
        await env.DB.prepare(
          `INSERT INTO snapshots (id, run_id, app_id, route, device, theme, status, created_at, failure_reason)
           VALUES (?, ?, ?, ?, ?, ?, 'failed', ?, ?)`,
        )
          .bind(
            snapId,
            msg.runId,
            msg.appId,
            shotRoute,
            device,
            theme,
            Date.now(),
            shot.reason ?? shot.skipped ?? "capture_failed",
          )
          .run();
        continue;
      }

      const bytes = base64ToBytes(b64Data);
      const objectKey = `snapshots/${msg.appId}/${msg.runId}/${snapId}.webp`;
      await env.BUCKET.put(objectKey, bytes, {
        httpMetadata: { contentType: shot.image?.type || "image/webp" },
      });

      await env.DB.prepare(
        `INSERT INTO snapshots (id, run_id, app_id, route, device, theme, status, object_key, width, height, hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?)`,
      )
        .bind(
          snapId,
          msg.runId,
          msg.appId,
          shotRoute,
          device,
          theme,
          objectKey,
          shot.image?.width ?? null,
          shot.image?.height ?? null,
          shot.hash ?? null,
          Date.now(),
        )
        .run();
    }
  }

  await env.DB.prepare(
    `UPDATE snapshot_runs SET status = ?, completed_at = ? WHERE id = ? AND app_id = ?`,
  )
    .bind(anyFailed ? "partial_failure" : "completed", Date.now(), msg.runId, msg.appId)
    .run();
}

async function processAiReviewJob(
  msg: AiReviewQueueMessage,
  env: JobsConsumerEnv,
  fetchImpl: typeof fetch,
): Promise<void> {
  // Idempotency guard: never re-run or double-bill on queue redelivery.
  const existingRun = await env.DB.prepare(
    `SELECT status FROM ai_runs WHERE id = ? AND app_id = ?`,
  )
    .bind(msg.runId, msg.appId)
    .first<{ status: string }>();
  if (!existingRun || existingRun.status === "completed" || existingRun.status === "failed") {
    return;
  }

  // Re-check app consent at execution time in case AI was disabled after queueing.
  const appsRepo = createAppsRepo(env.DB);
  const app = await appsRepo.getById(msg.appId);
  const apiKey = env.AI_API_KEY?.trim();
  if (!apiKey || !app || !app.enabled || app.settings.aiEnabled !== true) {
    await env.DB.prepare(
      `UPDATE ai_runs SET status = 'failed', completed_at = ?, error_reason = 'ai_disabled'
       WHERE id = ? AND app_id = ?`,
    )
      .bind(Date.now(), msg.runId, msg.appId)
      .run();
    return;
  }

  const provider = env.AI_PROVIDER?.trim() || "gemini";
  const model = env.AI_MODEL?.trim() || "gemini-2.5-flash";
  const promptData = await buildRedactedAiPrompt(env.DB, msg.appId, msg.scope);

  const endpoint =
    provider === "anthropic"
      ? "https://api.anthropic.com/v1/messages"
      : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const headers: Record<string, string> = { "content-type": "application/json" };
  let body: string;
  if (provider === "anthropic") {
    headers["x-api-key"] = apiKey;
    headers["anthropic-version"] = "2023-06-01";
    body = JSON.stringify({
      model,
      max_tokens: 1024,
      messages: [
        {
          role: "user",
          content: `Summarize key UX friction findings from this redacted analytics JSON:\n${promptData}`,
        },
      ],
    });
  } else {
    body = JSON.stringify({
      contents: [
        {
          parts: [
            {
              text: `Summarize key UX friction findings from this redacted analytics JSON:\n${promptData}`,
            },
          ],
        },
      ],
    });
  }

  const res = await fetchImpl(endpoint, { method: "POST", headers, body });
  if (!res.ok) {
    await env.DB.prepare(
      `UPDATE ai_runs SET status = 'failed', completed_at = ?, error_reason = ?
       WHERE id = ? AND app_id = ?`,
    )
      .bind(Date.now(), `provider_${res.status}`, msg.runId, msg.appId)
      .run();
    return;
  }

  const output = await res.json();
  await env.DB.prepare(
    `UPDATE ai_runs SET status = 'completed', output_json = ?, completed_at = ?
     WHERE id = ? AND app_id = ?`,
  )
    .bind(JSON.stringify(output), Date.now(), msg.runId, msg.appId)
    .run();
}

export async function processHubJobMessage(
  msg: HubJobMessage,
  env: JobsConsumerEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  if (msg.kind === "snapshot") {
    await processSnapshotJob(msg, env, fetchImpl);
    return;
  }
  if (msg.kind === "ai_review") {
    await processAiReviewJob(msg, env, fetchImpl);
  }
}

export async function handleJobsQueueBatch(
  batch: MessageBatch<HubJobMessage>,
  env: JobsConsumerEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  for (const message of batch.messages) {
    try {
      await processHubJobMessage(message.body, env, fetchImpl);
      message.ack();
    } catch (err) {
      await sendAlert(
        env,
        {
          severity: "critical",
          kind: "jobs_queue_error",
          appId: message.body?.appId,
          message: err instanceof Error ? err.message : "Job execution failed",
          meta: { jobKind: message.body?.kind, runId: message.body?.runId },
        },
        fetchImpl,
      ).catch(() => {});
      message.retry();
    }
  }
}
