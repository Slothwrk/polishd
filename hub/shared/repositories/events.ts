import type { PolishdEvent } from "../../../src/shared/types";
import { isUniqueConstraintError } from "../db";
import { buildInsertBatchStatement } from "./batches";

export interface IngestWriteResult {
  status: "accepted" | "duplicate";
  stored: number;
}

export interface EventsRepo {
  ingestBatchAtomically(input: {
    appId: string;
    batchId: string;
    sessionId: string;
    build: string | null;
    events: PolishdEvent[];
    receivedAt: number;
  }): Promise<IngestWriteResult>;
  recordSampledOutBatch(input: {
    appId: string;
    batchId: string;
    sessionId: string;
    build: string | null;
    receivedAt: number;
  }): Promise<"sampled_out" | "duplicate">;
}

/**
 * D1 caps bound parameters at 100 per SQL statement.
 * Each event INSERT binds 13 parameters (well under 100), and all statements
 * run inside one atomic `db.batch([...])` along with the `ingest_batches`
 * deduplication claim.
 */
export function createEventsRepo(db: D1Database): EventsRepo {
  return {
    async ingestBatchAtomically(input) {
      const statements: D1PreparedStatement[] = [
        buildInsertBatchStatement(db, {
          appId: input.appId,
          batchId: input.batchId,
          sessionId: input.sessionId,
          eventCount: input.events.length,
          build: input.build,
          receivedAt: input.receivedAt,
          status: "accepted",
          reason: null,
        }),
      ];

      const insertEventSql = `INSERT INTO events (
        app_id, batch_id, session_id, type, ts, path, selector, component, text, value, meta, received_at, build
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

      for (const e of input.events) {
        statements.push(
          db
            .prepare(insertEventSql)
            .bind(
              input.appId,
              input.batchId,
              input.sessionId,
              e.type,
              e.ts,
              e.path,
              e.selector ?? null,
              e.component ?? null,
              e.text ?? null,
              e.value ?? null,
              e.meta ? JSON.stringify(e.meta) : null,
              input.receivedAt,
              input.build,
            ),
        );
      }

      try {
        await db.batch(statements);
        return { status: "accepted", stored: input.events.length };
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          return { status: "duplicate", stored: 0 };
        }
        throw err;
      }
    },

    async recordSampledOutBatch(input) {
      try {
        await buildInsertBatchStatement(db, {
          appId: input.appId,
          batchId: input.batchId,
          sessionId: input.sessionId,
          eventCount: 0,
          build: input.build,
          receivedAt: input.receivedAt,
          status: "sampled_out",
          reason: "capture_sample_rate",
        }).run();
        return "sampled_out";
      } catch (err) {
        if (isUniqueConstraintError(err)) return "duplicate";
        throw err;
      }
    },
  };
}
