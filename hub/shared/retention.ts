import { rebuildDailyRollups } from "./rollups";

export interface RetentionEnv {
  DB: D1Database;
  BUCKET?: R2Bucket;
}

const DAY_MS = 86_400_000;
const DELETE_BATCH_LIMIT = 1000;
const MAX_BATCHES_PER_APP = 50;
const ROLLUP_RETENTION_DAYS = 395;

/**
 * Rebuilds daily rollups first (including any historical days about to expire),
 * then deletes expired raw events, batches, and expired R2 exports per app in
 * bounded chunks so D1 stays responsive.
 */
export async function runRetention(
  env: RetentionEnv,
  now: number = Date.now(),
): Promise<Record<string, number>> {
  // Always refresh today and yesterday rollups.
  const daysToRollup = new Set<string>([
    new Date(now).toISOString().slice(0, 10),
    new Date(now - DAY_MS).toISOString().slice(0, 10),
  ]);

  const { results: apps } = await env.DB.prepare(
    `SELECT id, retention_days FROM apps`,
  ).all<{ id: string; retention_days: number }>();

  // Also roll up historical days that have expiring raw events AND do not yet
  // have a rollup row, so partial multi-run deletions never overwrite an
  // already-completed historical day's totals.
  for (const app of apps) {
    const cutoff = now - app.retention_days * DAY_MS;
    const { results: expiringDays } = await env.DB.prepare(
      `SELECT DISTINCT strftime('%Y-%m-%d', e.ts / 1000, 'unixepoch') AS day
       FROM events e
       WHERE e.app_id = ? AND e.received_at < ?
         AND NOT EXISTS (
           SELECT 1 FROM daily_page_rollups r
           WHERE r.app_id = e.app_id AND r.day = strftime('%Y-%m-%d', e.ts / 1000, 'unixepoch')
         )`,
    )
      .bind(app.id, cutoff)
      .all<{ day: string | null }>();
    for (const row of expiringDays) {
      if (row.day) daysToRollup.add(row.day);
    }
  }

  for (const day of daysToRollup) {
    await rebuildDailyRollups(env, day, now);
  }

  const deletedByApp: Record<string, number> = {};
  const rollupCutoffDay = new Date(now - ROLLUP_RETENTION_DAYS * DAY_MS).toISOString().slice(0, 10);

  for (const app of apps) {
    const cutoff = now - app.retention_days * DAY_MS;
    let deleted = 0;

    for (let i = 0; i < MAX_BATCHES_PER_APP; i++) {
      const res = await env.DB.prepare(
        `DELETE FROM events
         WHERE id IN (
           SELECT id FROM events WHERE app_id = ? AND received_at < ? LIMIT ?
         )`,
      )
        .bind(app.id, cutoff, DELETE_BATCH_LIMIT)
        .run();
      const changes = res.meta.changes ?? 0;
      deleted += changes;
      if (changes < DELETE_BATCH_LIMIT) break;
    }

    for (let i = 0; i < MAX_BATCHES_PER_APP; i++) {
      const res = await env.DB.prepare(
        `DELETE FROM ingest_batches
         WHERE rowid IN (
           SELECT rowid FROM ingest_batches WHERE app_id = ? AND received_at < ? LIMIT ?
         )`,
      )
        .bind(app.id, cutoff, DELETE_BATCH_LIMIT)
        .run();
      const changes = res.meta.changes ?? 0;
      if (changes < DELETE_BATCH_LIMIT) break;
    }

    await env.DB.batch([
      env.DB.prepare(`DELETE FROM daily_page_rollups WHERE app_id = ? AND day < ?`).bind(
        app.id,
        rollupCutoffDay,
      ),
      env.DB.prepare(`DELETE FROM daily_type_rollups WHERE app_id = ? AND day < ?`).bind(
        app.id,
        rollupCutoffDay,
      ),
    ]);

    deletedByApp[app.id] = deleted;
  }

  // Prune expired exports and delete their R2 artifacts so exported telemetry
  // never outlives its expiry or retention window.
  const { results: expiredExports } = await env.DB.prepare(
    `SELECT id, object_key FROM exports WHERE expires_at IS NOT NULL AND expires_at < ? LIMIT 200`,
  )
    .bind(now)
    .all<{ id: string; object_key: string | null }>();
  if (expiredExports.length > 0) {
    if (env.BUCKET) {
      const keys = expiredExports
        .map((e) => e.object_key)
        .filter((k): k is string => Boolean(k));
      if (keys.length > 0) {
        await env.BUCKET.delete(keys);
      }
    }
    await env.DB.batch(
      expiredExports.map((e) => env.DB.prepare(`DELETE FROM exports WHERE id = ?`).bind(e.id)),
    );
  }

  return deletedByApp;
}
