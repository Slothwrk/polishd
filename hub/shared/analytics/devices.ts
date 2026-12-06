import { buildEventsWhere, type TenantFilter } from "./filter";

export interface DeviceBucket {
  device: "mobile" | "tablet" | "desktop" | "unknown";
  sessions: number;
}

export async function getDeviceBreakdown(
  db: D1Database,
  filter: TenantFilter,
): Promise<DeviceBucket[]> {
  const { clause, params } = buildEventsWhere(filter);
  const { results } = await db
    .prepare(
      `SELECT session_id, meta
       FROM events
       WHERE ${clause} AND type IN ('viewport', 'page_view') AND meta IS NOT NULL`,
    )
    .bind(...params)
    .all<{ session_id: string; meta: string }>();

  const buckets = new Map<DeviceBucket["device"], Set<string>>([
    ["mobile", new Set()],
    ["tablet", new Set()],
    ["desktop", new Set()],
    ["unknown", new Set()],
  ]);

  for (const row of results) {
    let bucket: DeviceBucket["device"] = "unknown";
    try {
      const parsed = JSON.parse(row.meta) as {
        w?: unknown;
        width?: unknown;
        vw?: unknown;
        viewportWidth?: unknown;
      };
      const width = Number(parsed.w ?? parsed.width ?? parsed.vw ?? parsed.viewportWidth);
      if (Number.isFinite(width) && width > 0) {
        if (width < 768) bucket = "mobile";
        else if (width < 1024) bucket = "tablet";
        else bucket = "desktop";
      }
    } catch {
      bucket = "unknown";
    }
    buckets.get(bucket)!.add(row.session_id);
  }

  return Array.from(buckets.entries()).map(([device, set]) => ({
    device,
    sessions: set.size,
  }));
}
