export interface AuditEntry {
  actor: string;
  action:
    | "app.create"
    | "app.update"
    | "app.disable"
    | "app.enable"
    | "app.delete"
    | "key.create"
    | "key.revoke"
    | "key.rotate"
    | "snapshot.run"
    | "ai.run"
    | "export.create";
  appId?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  meta?: Record<string, unknown> | null;
  createdAt?: number;
}

/**
 * Builds a D1 prepared statement for `audit_log` so callers can include it in
 * the same atomic `db.batch()` as the state mutation.
 */
export function buildAuditStatement(db: D1Database, entry: AuditEntry): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO audit_log (actor, action, app_id, target_type, target_id, meta, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      entry.actor,
      entry.action,
      entry.appId ?? null,
      entry.targetType ?? null,
      entry.targetId ?? null,
      entry.meta ? JSON.stringify(entry.meta) : null,
      entry.createdAt ?? Date.now(),
    );
}
