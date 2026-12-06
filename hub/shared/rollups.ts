export interface RollupsEnv {
  DB: D1Database;
}

function utcDayString(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Rebuilds `daily_page_rollups` and `daily_type_rollups` from `events`.
 * Idempotent: uses UPSERT on primary keys so re-running produces exact counts.
 */
export async function rebuildDailyRollups(
  env: RollupsEnv,
  day?: string,
  now: number = Date.now(),
  appId?: string,
): Promise<{ apps: number; rows: number }> {
  const targetDay = day ?? utcDayString(now);
  const apps = appId
    ? [{ id: appId }]
    : (await env.DB.prepare(`SELECT id FROM apps`).all<{ id: string }>()).results;

  let totalRows = 0;
  for (const app of apps) {
    const { results: pageRows } = await env.DB.prepare(
      `SELECT
         strftime('%Y-%m-%d', ts / 1000, 'unixepoch') AS day,
         path,
         COUNT(DISTINCT session_id) AS daily_sessions,
         SUM(CASE WHEN type = 'page_view' THEN 1 ELSE 0 END) AS page_views,
         SUM(CASE WHEN type = 'rage_click' THEN 1 ELSE 0 END) AS rage_clicks,
         SUM(CASE WHEN type = 'dead_click' THEN 1 ELSE 0 END) AS dead_clicks,
         COALESCE(SUM(CASE WHEN type = 'scroll_depth' THEN value ELSE 0 END), 0) AS scroll_sum,
         SUM(CASE WHEN type = 'scroll_depth' AND value IS NOT NULL THEN 1 ELSE 0 END) AS scroll_count
       FROM events
       WHERE app_id = ? AND strftime('%Y-%m-%d', ts / 1000, 'unixepoch') = ?
       GROUP BY day, path`,
    )
      .bind(app.id, targetDay)
      .all<{
        day: string;
        path: string;
        daily_sessions: number;
        page_views: number;
        rage_clicks: number;
        dead_clicks: number;
        scroll_sum: number;
        scroll_count: number;
      }>();

    const { results: typeRows } = await env.DB.prepare(
      `SELECT
         strftime('%Y-%m-%d', ts / 1000, 'unixepoch') AS day,
         type,
         COUNT(*) AS count
       FROM events
       WHERE app_id = ? AND strftime('%Y-%m-%d', ts / 1000, 'unixepoch') = ?
       GROUP BY day, type`,
    )
      .bind(app.id, targetDay)
      .all<{ day: string; type: string; count: number }>();

    const stmts: D1PreparedStatement[] = [];
    for (const r of pageRows) {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO daily_page_rollups
             (app_id, day, path, daily_sessions, page_views, rage_clicks, dead_clicks, scroll_depth_sum, scroll_depth_count)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(app_id, day, path) DO UPDATE SET
             daily_sessions = excluded.daily_sessions,
             page_views = excluded.page_views,
             rage_clicks = excluded.rage_clicks,
             dead_clicks = excluded.dead_clicks,
             scroll_depth_sum = excluded.scroll_depth_sum,
             scroll_depth_count = excluded.scroll_depth_count`,
        ).bind(
          app.id,
          r.day,
          r.path,
          r.daily_sessions,
          r.page_views,
          r.rage_clicks,
          r.dead_clicks,
          r.scroll_sum,
          r.scroll_count,
        ),
      );
    }

    for (const r of typeRows) {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO daily_type_rollups (app_id, day, type, count)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(app_id, day, type) DO UPDATE SET count = excluded.count`,
        ).bind(app.id, r.day, r.type, r.count),
      );
    }

    if (stmts.length > 0) {
      await env.DB.batch(stmts);
      totalRows += stmts.length;
    }
  }

  return { apps: apps.length, rows: totalRows };
}
