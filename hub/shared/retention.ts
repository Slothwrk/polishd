import { rebuildDailyRollups } from "./rollups";

export interface RetentionEnv {
  DB: D1Database;
}

const DAY_MS = 86_400_000;
const DELETE_BATCH_LIMIT = 1000;
const MAX_BATCHES_PER_APP = 50;
const ROLLUP_RETENTION_DAYS = 395;

/**
 * Rebuilds daily rollups first, then deletes expired raw events and batches per
 * app in bounded 1,000-row chunks so D1 stays responsive.
 */
export async function runRetention(
  env: RetentionEnv,
  now: number = Date.now(),
): Promise<Record<string, number>> {
  // Rebuild rollups for today and yesterday before pruning raw events.
  await rebuildDailyRollups(env, new Date(now).toISOString().slice(0, 10), now);
  await rebuildDailyRollups(env, new Date(now - DAY_MS).toISOString().slice(0, 10), now);

  const { results: apps } = await env.DB.prepare(
    `SELECT id, retention_days FROM apps`,
  ).all<{ id: string; retention_days: number }>();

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

  return deletedByApp;
}
