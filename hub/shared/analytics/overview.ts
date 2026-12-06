import {
  buildEventsWhere,
  shouldUseRollups,
  sinceDayString,
  type SessionsMode,
  type TenantFilter,
} from "./filter";

export interface OverviewStats {
  totalEvents: number;
  sessions: number;
  sessionsMode: SessionsMode;
  pageViews: number;
  rageClicks: number;
  deadClicks: number;
  avgScrollDepth: number;
}

export async function getOverview(
  db: D1Database,
  filter: TenantFilter,
  now: number = Date.now(),
): Promise<OverviewStats> {
  if (shouldUseRollups(filter, now)) {
    const sinceDay = sinceDayString(filter.since!);
    const [pageRow, typeRow] = await Promise.all([
      db
        .prepare(
          `SELECT
             COALESCE(SUM(daily_sessions), 0) AS sessions,
             COALESCE(SUM(page_views), 0) AS page_views,
             COALESCE(SUM(rage_clicks), 0) AS rage_clicks,
             COALESCE(SUM(dead_clicks), 0) AS dead_clicks,
             COALESCE(SUM(scroll_depth_sum), 0) AS scroll_sum,
             COALESCE(SUM(scroll_depth_count), 0) AS scroll_count
           FROM daily_page_rollups
           WHERE app_id = ? AND day >= ?`,
        )
        .bind(filter.appId, sinceDay)
        .first<{
          sessions: number;
          page_views: number;
          rage_clicks: number;
          dead_clicks: number;
          scroll_sum: number;
          scroll_count: number;
        }>(),
      db
        .prepare(
          `SELECT COALESCE(SUM(count), 0) AS total_events
           FROM daily_type_rollups
           WHERE app_id = ? AND day >= ?`,
        )
        .bind(filter.appId, sinceDay)
        .first<{ total_events: number }>(),
    ]);

    const scrollCount = pageRow?.scroll_count ?? 0;
    return {
      totalEvents: typeRow?.total_events ?? 0,
      sessions: pageRow?.sessions ?? 0,
      sessionsMode: "daily_sum",
      pageViews: pageRow?.page_views ?? 0,
      rageClicks: pageRow?.rage_clicks ?? 0,
      deadClicks: pageRow?.dead_clicks ?? 0,
      avgScrollDepth: scrollCount > 0 ? (pageRow?.scroll_sum ?? 0) / scrollCount : 0,
    };
  }

  const { clause, params } = buildEventsWhere(filter);
  const row = await db
    .prepare(
      `SELECT
         COUNT(*) AS total_events,
         COUNT(DISTINCT session_id) AS sessions,
         SUM(CASE WHEN type = 'page_view' THEN 1 ELSE 0 END) AS page_views,
         SUM(CASE WHEN type = 'rage_click' THEN 1 ELSE 0 END) AS rage_clicks,
         SUM(CASE WHEN type = 'dead_click' THEN 1 ELSE 0 END) AS dead_clicks,
         AVG(CASE WHEN type = 'scroll_depth' THEN value ELSE NULL END) AS avg_scroll
       FROM events
       WHERE ${clause}`,
    )
    .bind(...params)
    .first<{
      total_events: number;
      sessions: number;
      page_views: number | null;
      rage_clicks: number | null;
      dead_clicks: number | null;
      avg_scroll: number | null;
    }>();

  return {
    totalEvents: row?.total_events ?? 0,
    sessions: row?.sessions ?? 0,
    sessionsMode: "exact",
    pageViews: row?.page_views ?? 0,
    rageClicks: row?.rage_clicks ?? 0,
    deadClicks: row?.dead_clicks ?? 0,
    avgScrollDepth: row?.avg_scroll ?? 0,
  };
}
