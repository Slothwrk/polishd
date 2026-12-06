import { buildAuditStatement } from "./audit";

export interface ExportEnv {
  DB: D1Database;
  BUCKET: R2Bucket;
}

const EXPORT_TTL_MS = 24 * 60 * 60_000;

export async function createAppExport(
  env: ExportEnv,
  appId: string,
  actor: string,
  now: number = Date.now(),
): Promise<{ exportId: string; objectKey: string }> {
  const app = await env.DB.prepare(
    `SELECT id, slug, name, origins, enabled, retention_days, capture_sample_rate, created_at
     FROM apps WHERE id = ?`,
  )
    .bind(appId)
    .first<Record<string, unknown>>();
  if (!app) {
    throw new Error("app_not_found");
  }

  const exportId = `exp_${crypto.randomUUID().replace(/-/g, "")}`;
  const objectKey = `exports/${appId}/${exportId}.jsonl`;

  const lines: string[] = [JSON.stringify({ recordType: "app", ...app })];

  const { results: rollups } = await env.DB.prepare(
    `SELECT day, path, daily_sessions, page_views, rage_clicks, dead_clicks, scroll_depth_sum, scroll_depth_count
     FROM daily_page_rollups WHERE app_id = ? ORDER BY day ASC, path ASC`,
  )
    .bind(appId)
    .all<Record<string, unknown>>();
  for (const r of rollups) {
    lines.push(JSON.stringify({ recordType: "daily_page_rollup", ...r }));
  }

  const { results: events } = await env.DB.prepare(
    `SELECT id, batch_id, session_id, type, ts, path, selector, component, text, value, meta, received_at, build
     FROM events WHERE app_id = ? ORDER BY id ASC LIMIT 50000`,
  )
    .bind(appId)
    .all<Record<string, unknown>>();
  for (const e of events) {
    lines.push(JSON.stringify({ recordType: "event", ...e }));
  }

  await env.BUCKET.put(objectKey, lines.join("\n") + "\n", {
    httpMetadata: { contentType: "application/x-ndjson; charset=utf-8" },
  });

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO exports (id, app_id, actor, status, object_key, created_at, expires_at)
       VALUES (?, ?, ?, 'completed', ?, ?, ?)`,
    ).bind(exportId, appId, actor, objectKey, now, now + EXPORT_TTL_MS),
    buildAuditStatement(env.DB, {
      actor,
      action: "export.create",
      appId,
      targetType: "export",
      targetId: exportId,
      meta: { eventCount: events.length, rollupCount: rollups.length },
      createdAt: now,
    }),
  ]);

  return { exportId, objectKey };
}
