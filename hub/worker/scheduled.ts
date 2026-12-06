import { backupControlPlane } from "../shared/backup";
import { runRetention } from "../shared/retention";

export interface ScheduledEnv {
  DB: D1Database;
  BUCKET: R2Bucket;
}

/**
 * Daily cron entrypoint (configured on the ingest Worker in `wrangler.ingest.jsonc`):
 * 1. Rebuilds daily rollups and prunes expired raw events/batches per app.
 * 2. Writes a redacted control-plane JSONL backup to R2.
 */
export async function handleScheduled(
  env: ScheduledEnv,
  now: number = Date.now(),
): Promise<{ deletedByApp: Record<string, number>; backupKey: string }> {
  const deletedByApp = await runRetention(env, now);
  const backup = await backupControlPlane(env, now);
  return { deletedByApp, backupKey: backup.objectKey };
}
