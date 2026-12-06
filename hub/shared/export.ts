import { buildAuditStatement } from "./audit";

export interface ExportEnv {
  DB: D1Database;
  BUCKET: R2Bucket;
}

const EXPORT_TTL_MS = 24 * 60 * 60_000;

export async function createAppExport(
  env: ExportEnv,
  appId: string,
  actor: string,
  now: number = Date.now(),
): Promise<{ exportId: string; objectKey: string }> {
  const app = await env.DB.prepare(
    `SELECT id, slug, name, origins, enabled, retention_days, capture_sample_rate, created_at
     FROM apps WHERE id = ?`,
  )
    .bind(appId)
    .first<Record<string, unknown>>();
  if (!app) {
    throw new Error("app_not_found");
  }

  const exportId = `exp_${crypto.randomUUID().replace(/-/g, "")}`;
  const objectKey = `exports/${appId}/${exportId}.jsonl`;

  const encoder = new TextEncoder();
  // R2 requires all non-final multipart upload parts to have identical byte size (>= 5 MiB).
  const PART_SIZE = 5 * 1024 * 1024;
  let pendingChunks: Uint8Array[] = [];
  let pendingBytes = 0;
  let multipart: R2MultipartUpload | null = null;
  const uploadedParts: R2UploadedPart[] = [];
  let partNumber = 1;

  const pushLine = (record: Record<string, unknown>) => {
    const bytes = encoder.encode(JSON.stringify(record) + "\n");
    pendingChunks.push(bytes);
    pendingBytes += bytes.byteLength;
  };

  const mergePending = (): Uint8Array => {
    const merged = new Uint8Array(pendingBytes);
    let offset = 0;
    for (const c of pendingChunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    return merged;
  };

  const flushExactParts = async () => {
    if (pendingBytes < PART_SIZE) return;
    if (!multipart) {
      multipart = await env.BUCKET.createMultipartUpload(objectKey, {
        httpMetadata: { contentType: "application/x-ndjson; charset=utf-8" },
      });
    }
    const merged = mergePending();
    let offset = 0;
    while (merged.byteLength - offset >= PART_SIZE) {
      const partBytes = merged.subarray(offset, offset + PART_SIZE);
      const part = await multipart.uploadPart(partNumber++, partBytes);
      uploadedParts.push(part);
      offset += PART_SIZE;
    }
    const remainder = merged.slice(offset);
    pendingChunks = remainder.byteLength > 0 ? [remainder] : [];
    pendingBytes = remainder.byteLength;
  };

  pushLine({ recordType: "app", ...app });

  const { results: rollups } = await env.DB.prepare(
    `SELECT day, path, daily_sessions, page_views, rage_clicks, dead_clicks, scroll_depth_sum, scroll_depth_count
     FROM daily_page_rollups WHERE app_id = ? ORDER BY day ASC, path ASC`,
  )
    .bind(appId)
    .all<Record<string, unknown>>();
  for (const r of rollups) {
    pushLine({ recordType: "daily_page_rollup", ...r });
  }

  let lastId = 0;
  let eventCount = 0;
  const PAGE_SIZE = 5000;
  try {
    while (true) {
      const { results: batch } = await env.DB.prepare(
        `SELECT id, batch_id, session_id, type, ts, path, selector, component, text, value, meta, received_at, build
         FROM events WHERE app_id = ? AND id > ? ORDER BY id ASC LIMIT ?`,
      )
        .bind(appId, lastId, PAGE_SIZE)
        .all<Record<string, unknown>>();
      if (batch.length === 0) break;
      for (const e of batch) {
        pushLine({ recordType: "event", ...e });
      }
      eventCount += batch.length;
      lastId = Number(batch[batch.length - 1]!.id);
      if (pendingBytes >= PART_SIZE) {
        await flushExactParts();
      }
      if (batch.length < PAGE_SIZE) break;
    }

    const activeUpload = multipart as R2MultipartUpload | null;
    if (activeUpload) {
      if (pendingBytes > 0) {
        const part = await activeUpload.uploadPart(partNumber++, mergePending());
        uploadedParts.push(part);
      }
      await activeUpload.complete(uploadedParts);
    } else {
      await env.BUCKET.put(objectKey, mergePending(), {
        httpMetadata: { contentType: "application/x-ndjson; charset=utf-8" },
      });
    }
  } catch (err) {
    const activeUpload = multipart as R2MultipartUpload | null;
    if (activeUpload) {
      await activeUpload.abort().catch(() => {});
    }
    throw err;
  }

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO exports (id, app_id, actor, status, object_key, created_at, expires_at)
       VALUES (?, ?, ?, 'completed', ?, ?, ?)`,
    ).bind(exportId, appId, actor, objectKey, now, now + EXPORT_TTL_MS),
    buildAuditStatement(env.DB, {
      actor,
      action: "export.create",
      appId,
      targetType: "export",
      targetId: exportId,
      meta: { eventCount, rollupCount: rollups.length },
      createdAt: now,
    }),
  ]);

  return { exportId, objectKey };
}
