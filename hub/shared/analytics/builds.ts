import { buildEventsWhere, type TenantFilter } from "./filter";

export interface BuildStat {
  build: string;
  events: number;
  sessions: number;
  rageClicks: number;
  deadClicks: number;
  firstSeen: number;
  lastSeen: number;
}

export async function getBuilds(
  db: D1Database,
  filter: TenantFilter,
  limit = 20,
): Promise<BuildStat[]> {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const { clause, params } = buildEventsWhere({ ...filter, build: null });
  const { results } = await db
    .prepare(
      `SELECT
         build,
         COUNT(*) AS events,
         COUNT(DISTINCT session_id) AS sessions,
         SUM(CASE WHEN type = 'rage_click' THEN 1 ELSE 0 END) AS rage_clicks,
         SUM(CASE WHEN type = 'dead_click' THEN 1 ELSE 0 END) AS dead_clicks,
         MIN(ts) AS first_seen,
         MAX(ts) AS last_seen
       FROM events
       WHERE ${clause} AND build IS NOT NULL AND build != ''
       GROUP BY build
       ORDER BY last_seen DESC
       LIMIT ?`,
    )
    .bind(...params, safeLimit)
    .all<{
      build: string;
      events: number;
      sessions: number;
      rage_clicks: number;
      dead_clicks: number;
      first_seen: number;
      last_seen: number;
    }>();

  return results.map((r) => ({
    build: r.build,
    events: r.events,
    sessions: r.sessions,
    rageClicks: r.rage_clicks,
    deadClicks: r.dead_clicks,
    firstSeen: r.first_seen,
    lastSeen: r.last_seen,
  }));
}
