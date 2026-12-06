import { buildEventsWhere, type TenantFilter } from "./filter";

export interface FrictionIndex {
  totalClicks: number;
  rageClicks: number;
  deadClicks: number;
  frictionRate: number;
  topPages: Array<{ path: string; rageClicks: number; deadClicks: number }>;
}

export async function getFriction(db: D1Database, filter: TenantFilter): Promise<FrictionIndex> {
  const { clause, params } = buildEventsWhere(filter);
  const [totals, pages] = await Promise.all([
    db
      .prepare(
        `SELECT
           SUM(CASE WHEN type IN ('click', 'rage_click', 'dead_click') THEN 1 ELSE 0 END) AS total_clicks,
           SUM(CASE WHEN type = 'rage_click' THEN 1 ELSE 0 END) AS rage_clicks,
           SUM(CASE WHEN type = 'dead_click' THEN 1 ELSE 0 END) AS dead_clicks
         FROM events
         WHERE ${clause}`,
      )
      .bind(...params)
      .first<{ total_clicks: number | null; rage_clicks: number | null; dead_clicks: number | null }>(),
    db
      .prepare(
        `SELECT
           path,
           SUM(CASE WHEN type = 'rage_click' THEN 1 ELSE 0 END) AS rage_clicks,
           SUM(CASE WHEN type = 'dead_click' THEN 1 ELSE 0 END) AS dead_clicks
         FROM events
         WHERE ${clause} AND type IN ('rage_click', 'dead_click')
         GROUP BY path
         ORDER BY (rage_clicks + dead_clicks) DESC
         LIMIT 10`,
      )
      .bind(...params)
      .all<{ path: string; rage_clicks: number; dead_clicks: number }>(),
  ]);

  const totalClicks = totals?.total_clicks ?? 0;
  const rageClicks = totals?.rage_clicks ?? 0;
  const deadClicks = totals?.dead_clicks ?? 0;
  return {
    totalClicks,
    rageClicks,
    deadClicks,
    frictionRate: totalClicks > 0 ? (rageClicks + deadClicks) / totalClicks : 0,
    topPages: pages.results.map((p) => ({
      path: p.path,
      rageClicks: p.rage_clicks,
      deadClicks: p.dead_clicks,
    })),
  };
}
