import {
  buildEventsWhere,
  shouldUseRollups,
  sinceDayString,
  type SessionsMode,
  type TenantFilter,
} from "./filter";

export interface TrendBucket {
  day: string;
  sessions: number;
  pageViews: number;
  rageClicks: number;
  deadClicks: number;
  totalEvents: number;
}

export interface MetricTrends {
  sessionsMode: SessionsMode;
  buckets: TrendBucket[];
}

export async function getMetricTrends(
  db: D1Database,
  filter: TenantFilter,
  now: number = Date.now(),
): Promise<MetricTrends> {
  if (shouldUseRollups(filter, now)) {
    const sinceDay = sinceDayString(filter.since!);
    const [pageRows, typeRows] = await Promise.all([
      db
        .prepare(
          `SELECT
             day,
             COALESCE(SUM(daily_sessions), 0) AS sessions,
             COALESCE(SUM(page_views), 0) AS page_views,
             COALESCE(SUM(rage_clicks), 0) AS rage_clicks,
             COALESCE(SUM(dead_clicks), 0) AS dead_clicks
           FROM daily_page_rollups
           WHERE app_id = ? AND day >= ?
           GROUP BY day
           ORDER BY day ASC`,
        )
        .bind(filter.appId, sinceDay)
        .all<{
          day: string;
          sessions: number;
          page_views: number;
          rage_clicks: number;
          dead_clicks: number;
        }>(),
      db
        .prepare(
          `SELECT day, COALESCE(SUM(count), 0) AS total_events
           FROM daily_type_rollups
           WHERE app_id = ? AND day >= ?
           GROUP BY day
           ORDER BY day ASC`,
        )
        .bind(filter.appId, sinceDay)
        .all<{ day: string; total_events: number }>(),
    ]);

    const totalsByDay = new Map(typeRows.results.map((r) => [r.day, r.total_events]));
    const days = new Set<string>([
      ...pageRows.results.map((r) => r.day),
      ...typeRows.results.map((r) => r.day),
    ]);
    const pageByDay = new Map(pageRows.results.map((r) => [r.day, r]));

    return {
      sessionsMode: "daily_sum",
      buckets: Array.from(days)
        .sort()
        .map((day) => {
          const p = pageByDay.get(day);
          return {
            day,
            sessions: p?.sessions ?? 0,
            pageViews: p?.page_views ?? 0,
            rageClicks: p?.rage_clicks ?? 0,
            deadClicks: p?.dead_clicks ?? 0,
            totalEvents: totalsByDay.get(day) ?? 0,
          };
        }),
    };
  }

  const { clause, params } = buildEventsWhere(filter);
  const { results } = await db
    .prepare(
      `SELECT
         strftime('%Y-%m-%d', ts / 1000, 'unixepoch') AS day,
         COUNT(DISTINCT session_id) AS sessions,
         SUM(CASE WHEN type = 'page_view' THEN 1 ELSE 0 END) AS page_views,
         SUM(CASE WHEN type = 'rage_click' THEN 1 ELSE 0 END) AS rage_clicks,
         SUM(CASE WHEN type = 'dead_click' THEN 1 ELSE 0 END) AS dead_clicks,
         COUNT(*) AS total_events
       FROM events
       WHERE ${clause}
       GROUP BY day
       ORDER BY day ASC`,
    )
    .bind(...params)
    .all<{
      day: string;
      sessions: number;
      page_views: number;
      rage_clicks: number;
      dead_clicks: number;
      total_events: number;
    }>();

  return {
    sessionsMode: "exact",
    buckets: results.map((r) => ({
      day: r.day,
      sessions: r.sessions,
      pageViews: r.page_views,
      rageClicks: r.rage_clicks,
      deadClicks: r.dead_clicks,
      totalEvents: r.total_events,
    })),
  };
}
