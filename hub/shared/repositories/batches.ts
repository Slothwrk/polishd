export interface IngestBatchRecord {
  appId: string;
  batchId: string;
  sessionId: string;
  eventCount: number;
  build: string | null;
  receivedAt: number;
  status: "accepted" | "sampled_out";
  reason: string | null;
}

export function buildInsertBatchStatement(
  db: D1Database,
  input: IngestBatchRecord,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO ingest_batches (app_id, batch_id, session_id, event_count, build, received_at, status, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      input.appId,
      input.batchId,
      input.sessionId,
      input.eventCount,
      input.build,
      input.receivedAt,
      input.status,
      input.reason,
    );
}
