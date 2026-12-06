import {
  buildEventsWhere,
  shouldUseRollups,
  sinceDayString,
  type SessionsMode,
  type TenantFilter,
} from "./filter";

export interface PageStat {
  path: string;
  sessions: number;
  pageViews: number;
  rageClicks: number;
  deadClicks: number;
  avgScrollDepth: number;
}

export interface PageStatsResult {
  sessionsMode: SessionsMode;
  pages: PageStat[];
}

export async function getPageStats(
  db: D1Database,
  filter: TenantFilter,
  limit = 50,
  now: number = Date.now(),
): Promise<PageStatsResult> {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));

  if (shouldUseRollups(filter, now)) {
    const sinceDay = sinceDayString(filter.since!);
    const { results } = await db
      .prepare(
        `SELECT
           path,
           COALESCE(SUM(daily_sessions), 0) AS sessions,
           COALESCE(SUM(page_views), 0) AS page_views,
           COALESCE(SUM(rage_clicks), 0) AS rage_clicks,
           COALESCE(SUM(dead_clicks), 0) AS dead_clicks,
           COALESCE(SUM(scroll_depth_sum), 0) AS scroll_sum,
           COALESCE(SUM(scroll_depth_count), 0) AS scroll_count
         FROM daily_page_rollups
         WHERE app_id = ? AND day >= ?
         GROUP BY path
         ORDER BY page_views DESC, sessions DESC
         LIMIT ?`,
      )
      .bind(filter.appId, sinceDay, safeLimit)
      .all<{
        path: string;
        sessions: number;
        page_views: number;
        rage_clicks: number;
        dead_clicks: number;
        scroll_sum: number;
        scroll_count: number;
      }>();

    return {
      sessionsMode: "daily_sum",
      pages: results.map((r) => ({
        path: r.path,
        sessions: r.sessions,
        pageViews: r.page_views,
        rageClicks: r.rage_clicks,
        deadClicks: r.dead_clicks,
        avgScrollDepth: r.scroll_count > 0 ? r.scroll_sum / r.scroll_count : 0,
      })),
    };
  }

  const { clause, params } = buildEventsWhere(filter);
  const { results } = await db
    .prepare(
      `SELECT
         path,
         COUNT(DISTINCT session_id) AS sessions,
         SUM(CASE WHEN type = 'page_view' THEN 1 ELSE 0 END) AS page_views,
         SUM(CASE WHEN type = 'rage_click' THEN 1 ELSE 0 END) AS rage_clicks,
         SUM(CASE WHEN type = 'dead_click' THEN 1 ELSE 0 END) AS dead_clicks,
         AVG(CASE WHEN type = 'scroll_depth' THEN value ELSE NULL END) AS avg_scroll
       FROM events
       WHERE ${clause}
       GROUP BY path
       ORDER BY page_views DESC, sessions DESC
       LIMIT ?`,
    )
    .bind(...params, safeLimit)
    .all<{
      path: string;
      sessions: number;
      page_views: number;
      rage_clicks: number;
      dead_clicks: number;
      avg_scroll: number | null;
    }>();

  return {
    sessionsMode: "exact",
    pages: results.map((r) => ({
      path: r.path,
      sessions: r.sessions,
      pageViews: r.page_views,
      rageClicks: r.rage_clicks,
      deadClicks: r.dead_clicks,
      avgScrollDepth: r.avg_scroll ?? 0,
    })),
  };
}
