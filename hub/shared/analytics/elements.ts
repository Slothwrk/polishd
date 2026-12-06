import { buildEventsWhere, type TenantFilter } from "./filter";

export interface ElementStat {
  path: string;
  selector: string;
  text: string | null;
  clicks: number;
  rageClicks: number;
  deadClicks: number;
}

export async function getElementStats(
  db: D1Database,
  filter: TenantFilter,
  limit = 50,
): Promise<ElementStat[]> {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const { clause, params } = buildEventsWhere(filter);
  const { results } = await db
    .prepare(
      `SELECT
         path,
         selector,
         MAX(text) AS text,
         SUM(CASE WHEN type = 'click' THEN 1 ELSE 0 END) AS clicks,
         SUM(CASE WHEN type = 'rage_click' THEN 1 ELSE 0 END) AS rage_clicks,
         SUM(CASE WHEN type = 'dead_click' THEN 1 ELSE 0 END) AS dead_clicks
       FROM events
       WHERE ${clause}
         AND selector IS NOT NULL
         AND type IN ('click', 'rage_click', 'dead_click')
       GROUP BY path, selector
       ORDER BY (rage_clicks + dead_clicks) DESC, clicks DESC
       LIMIT ?`,
    )
    .bind(...params, safeLimit)
    .all<{
      path: string;
      selector: string;
      text: string | null;
      clicks: number;
      rage_clicks: number;
      dead_clicks: number;
    }>();

  return results.map((r) => ({
    path: r.path,
    selector: r.selector,
    text: r.text,
    clicks: r.clicks,
    rageClicks: r.rage_clicks,
    deadClicks: r.dead_clicks,
  }));
}
