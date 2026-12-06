import { buildEventsWhere, type TenantFilter } from "./filter";

export interface SessionJourney {
  sessionId: string;
  firstTs: number;
  lastTs: number;
  eventCount: number;
  paths: string[];
}

export async function getSessionJourneys(
  db: D1Database,
  filter: TenantFilter,
  limit = 30,
): Promise<SessionJourney[]> {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const { clause, params } = buildEventsWhere(filter);

  const { results: sessions } = await db
    .prepare(
      `SELECT
         session_id,
         MIN(ts) AS first_ts,
         MAX(ts) AS last_ts,
         COUNT(*) AS event_count
       FROM events
       WHERE ${clause}
       GROUP BY session_id
       ORDER BY last_ts DESC
       LIMIT ?`,
    )
    .bind(...params, safeLimit)
    .all<{ session_id: string; first_ts: number; last_ts: number; event_count: number }>();

  if (sessions.length === 0) return [];

  const journeys: SessionJourney[] = [];
  for (const s of sessions) {
    const { results: views } = await db
      .prepare(
        `SELECT path
         FROM events
         WHERE ${clause} AND session_id = ? AND type = 'page_view'
         ORDER BY ts ASC
         LIMIT 50`,
      )
      .bind(...params, s.session_id)
      .all<{ path: string }>();

    journeys.push({
      sessionId: s.session_id,
      firstTs: s.first_ts,
      lastTs: s.last_ts,
      eventCount: s.event_count,
      paths: views.map((v) => v.path),
    });
  }
  return journeys;
}
