export interface BackupEnv {
  DB: D1Database;
  BUCKET: R2Bucket;
}

/**
 * Writes a daily control-plane backup JSONL to private R2.
 * Never exports `ingest_keys.secret_hash` or any plaintext secret.
 */
export async function backupControlPlane(
  env: BackupEnv,
  now: number = Date.now(),
): Promise<{ objectKey: string; records: number }> {
  const day = new Date(now).toISOString().slice(0, 10);
  const objectKey = `backups/control-plane-${day}.jsonl`;

  const [apps, keys, meta] = await Promise.all([
    env.DB.prepare(
      `SELECT id, slug, name, origins, enabled, retention_days, capture_sample_rate, settings, created_at, updated_at, disabled_at
       FROM apps ORDER BY created_at ASC`,
    ).all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT id, app_id, prefix, created_at, rotated_at, revoked_at, last_used_at
       FROM ingest_keys ORDER BY created_at ASC`,
    ).all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT app_id, key, value, updated_at FROM app_meta ORDER BY app_id ASC, key ASC`,
    ).all<Record<string, unknown>>(),
  ]);

  const lines: string[] = [];
  for (const row of apps.results) lines.push(JSON.stringify({ table: "apps", ...row }));
  for (const row of keys.results) lines.push(JSON.stringify({ table: "ingest_keys", ...row }));
  for (const row of meta.results) lines.push(JSON.stringify({ table: "app_meta", ...row }));

  await env.BUCKET.put(objectKey, lines.join("\n") + (lines.length ? "\n" : ""), {
    httpMetadata: { contentType: "application/x-ndjson; charset=utf-8" },
  });

  return { objectKey, records: lines.length };
}
