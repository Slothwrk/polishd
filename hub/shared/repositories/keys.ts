import { constantTimeEqualHex, generateIngestKey } from "../keys";

export const LAST_USED_THROTTLE_MS = 5 * 60_000;

export interface IngestKeyRecord {
  id: string;
  appId: string;
  prefix: string;
  secretHash: string;
  createdAt: number;
  rotatedAt: number | null;
  revokedAt: number | null;
  lastUsedAt: number | null;
}

interface IngestKeyRow {
  id: string;
  app_id: string;
  prefix: string;
  secret_hash: string;
  created_at: number;
  rotated_at: number | null;
  revoked_at: number | null;
  last_used_at: number | null;
}

function mapKeyRow(row: IngestKeyRow): IngestKeyRecord {
  return {
    id: row.id,
    appId: row.app_id,
    prefix: row.prefix,
    secretHash: row.secret_hash,
    createdAt: row.created_at,
    rotatedAt: row.rotated_at,
    revokedAt: row.revoked_at,
    lastUsedAt: row.last_used_at,
  };
}

export interface KeysRepo {
  create(input: { appId: string }): Promise<{ record: IngestKeyRecord; plaintext: string }>;
  findActiveByHash(hash: string): Promise<IngestKeyRecord | null>;
  listByApp(appId: string): Promise<IngestKeyRecord[]>;
  revoke(appId: string, keyId: string): Promise<boolean>;
  rotate(
    appId: string,
    keyId: string,
  ): Promise<{ record: IngestKeyRecord; plaintext: string } | null>;
  touchLastUsed(keyId: string, now: number, prevLastUsedAt: number | null): Promise<boolean>;
}

export function createKeysRepo(db: D1Database): KeysRepo {
  return {
    async create(input) {
      const generated = await generateIngestKey();
      const id = `key_${crypto.randomUUID().replace(/-/g, "")}`;
      const now = Date.now();
      await db
        .prepare(
          `INSERT INTO ingest_keys (id, app_id, prefix, secret_hash, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(id, input.appId, generated.prefix, generated.sha256Hex, now)
        .run();
      return {
        plaintext: generated.plaintext,
        record: {
          id,
          appId: input.appId,
          prefix: generated.prefix,
          secretHash: generated.sha256Hex,
          createdAt: now,
          rotatedAt: null,
          revokedAt: null,
          lastUsedAt: null,
        },
      };
    },

    async findActiveByHash(hash) {
      const row = await db
        .prepare(`SELECT * FROM ingest_keys WHERE secret_hash = ? AND revoked_at IS NULL`)
        .bind(hash)
        .first<IngestKeyRow>();
      if (!row) return null;
      if (!constantTimeEqualHex(row.secret_hash, hash)) return null;
      return mapKeyRow(row);
    },

    async listByApp(appId) {
      const { results } = await db
        .prepare(`SELECT * FROM ingest_keys WHERE app_id = ? ORDER BY created_at DESC`)
        .bind(appId)
        .all<IngestKeyRow>();
      return results.map(mapKeyRow);
    },

    async revoke(appId, keyId) {
      const now = Date.now();
      const res = await db
        .prepare(
          `UPDATE ingest_keys SET revoked_at = ? WHERE id = ? AND app_id = ? AND revoked_at IS NULL`,
        )
        .bind(now, keyId, appId)
        .run();
      return (res.meta.changes ?? 0) > 0;
    },

    async rotate(appId, keyId) {
      const existing = await db
        .prepare(`SELECT * FROM ingest_keys WHERE id = ? AND app_id = ? AND revoked_at IS NULL`)
        .bind(keyId, appId)
        .first<IngestKeyRow>();
      if (!existing) return null;

      const generated = await generateIngestKey();
      const newId = `key_${crypto.randomUUID().replace(/-/g, "")}`;
      const now = Date.now();

      await db.batch([
        db
          .prepare(`UPDATE ingest_keys SET revoked_at = ?, rotated_at = ? WHERE id = ? AND app_id = ?`)
          .bind(now, now, keyId, appId),
        db
          .prepare(
            `INSERT INTO ingest_keys (id, app_id, prefix, secret_hash, created_at)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .bind(newId, appId, generated.prefix, generated.sha256Hex, now),
      ]);

      return {
        plaintext: generated.plaintext,
        record: {
          id: newId,
          appId,
          prefix: generated.prefix,
          secretHash: generated.sha256Hex,
          createdAt: now,
          rotatedAt: null,
          revokedAt: null,
          lastUsedAt: null,
        },
      };
    },

    async touchLastUsed(keyId, now, prevLastUsedAt) {
      if (prevLastUsedAt !== null && now - prevLastUsedAt < LAST_USED_THROTTLE_MS) {
        return false;
      }
      await db
        .prepare(`UPDATE ingest_keys SET last_used_at = ? WHERE id = ?`)
        .bind(now, keyId)
        .run();
      return true;
    },
  };
}
