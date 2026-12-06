import { buildAuditStatement } from "./audit";

export interface DeletionEnv {
  DB: D1Database;
  BUCKET: R2Bucket;
}

const DELETE_BATCH_LIMIT = 1000;

async function deleteR2Prefix(bucket: R2Bucket, prefix: string): Promise<void> {
  let cursor: string | undefined;
  while (true) {
    const listed = await bucket.list({ prefix, cursor, limit: 500 });
    if (listed.objects.length > 0) {
      await bucket.delete(listed.objects.map((o) => o.key));
    }
    if (!listed.truncated) break;
    cursor = listed.cursor;
  }
}

/**
 * Permanently deletes an app's telemetry, rollups, keys, snapshots, exports,
 * and R2 artifacts in bounded batches. Disables the app and revokes all keys
 * first, leaving only a minimal audit tombstone in `audit_log`.
 */
export async function deleteAppData(
  env: DeletionEnv,
  appId: string,
  actor: string,
  now: number = Date.now(),
): Promise<void> {
  // 1. Immediately block ingest by disabling the app and revoking all active keys.
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE apps SET enabled = 0, disabled_at = ?, updated_at = ? WHERE id = ?`,
    ).bind(now, now, appId),
    env.DB.prepare(
      `UPDATE ingest_keys SET revoked_at = ? WHERE app_id = ? AND revoked_at IS NULL`,
    ).bind(now, appId),
  ]);

  // 2. Delete raw events in bounded 1,000-row chunks.
  while (true) {
    const res = await env.DB.prepare(
      `DELETE FROM events WHERE id IN (SELECT id FROM events WHERE app_id = ? LIMIT ?)`,
    )
      .bind(appId, DELETE_BATCH_LIMIT)
      .run();
    if ((res.meta.changes ?? 0) < DELETE_BATCH_LIMIT) break;
  }

  // 3. Delete R2 objects owned by this app.
  await deleteR2Prefix(env.BUCKET, `snapshots/${appId}/`);
  await deleteR2Prefix(env.BUCKET, `exports/${appId}/`);

  // 4. Delete dependent rows in FK-safe order and write minimal audit tombstone.
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM ingest_batches WHERE app_id = ?`).bind(appId),
    env.DB.prepare(`DELETE FROM daily_page_rollups WHERE app_id = ?`).bind(appId),
    env.DB.prepare(`DELETE FROM daily_type_rollups WHERE app_id = ?`).bind(appId),
    env.DB.prepare(`DELETE FROM app_meta WHERE app_id = ?`).bind(appId),
    env.DB.prepare(`DELETE FROM snapshots WHERE app_id = ?`).bind(appId),
    env.DB.prepare(`DELETE FROM snapshot_runs WHERE app_id = ?`).bind(appId),
    env.DB.prepare(`DELETE FROM ai_runs WHERE app_id = ?`).bind(appId),
    env.DB.prepare(`DELETE FROM exports WHERE app_id = ?`).bind(appId),
    env.DB.prepare(`DELETE FROM ingest_keys WHERE app_id = ?`).bind(appId),
    env.DB.prepare(`DELETE FROM apps WHERE id = ?`).bind(appId),
    buildAuditStatement(env.DB, {
      actor,
      action: "app.delete",
      appId,
      targetType: "app",
      targetId: appId,
      meta: { tombstone: true },
      createdAt: now,
    }),
  ]);
}
