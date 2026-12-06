export interface CaptureHealth {
  appId: string;
  batchesLast24h: number;
  acceptedLast24h: number;
  sampledOutLast24h: number;
  eventsLast24h: number;
  lastBatchAt: number | null;
  lastDoctorProbeAt: number | null;
  alertWebhookConfigured: boolean;
}

export async function getCaptureHealth(
  db: D1Database,
  appId: string,
  opts: { now?: number; alertWebhookConfigured?: boolean } = {},
): Promise<CaptureHealth> {
  const now = opts.now ?? Date.now();
  const since = now - 86_400_000;

  const [batchRow, probeRow] = await Promise.all([
    db
      .prepare(
        `SELECT
           COUNT(*) AS batches,
           SUM(CASE WHEN status = 'accepted' THEN 1 ELSE 0 END) AS accepted,
           SUM(CASE WHEN status = 'sampled_out' THEN 1 ELSE 0 END) AS sampled_out,
           COALESCE(SUM(event_count), 0) AS events,
           MAX(received_at) AS last_batch_at
         FROM ingest_batches
         WHERE app_id = ? AND received_at >= ?`,
      )
      .bind(appId, since)
      .first<{
        batches: number;
        accepted: number | null;
        sampled_out: number | null;
        events: number;
        last_batch_at: number | null;
      }>(),
    db
      .prepare(
        `SELECT value
         FROM app_meta
         WHERE app_id = ? AND key = 'doctor_probe'`,
      )
      .bind(appId)
      .first<{ value: string }>(),
  ]);

  const parsedProbe = probeRow ? Number(probeRow.value) : NaN;
  return {
    appId,
    batchesLast24h: batchRow?.batches ?? 0,
    acceptedLast24h: batchRow?.accepted ?? 0,
    sampledOutLast24h: batchRow?.sampled_out ?? 0,
    eventsLast24h: batchRow?.events ?? 0,
    lastBatchAt: batchRow?.last_batch_at ?? null,
    lastDoctorProbeAt: Number.isFinite(parsedProbe) ? parsedProbe : null,
    alertWebhookConfigured: Boolean(opts.alertWebhookConfigured),
  };
}
