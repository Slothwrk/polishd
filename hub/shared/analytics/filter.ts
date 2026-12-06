export interface TenantFilter {
  appId: string;
  since?: number | null;
  build?: string | null;
  retentionDays?: number;
}

export type SessionsMode = "exact" | "daily_sum";

const DAY_MS = 86_400_000;
const ROLLUP_BOUNDARY_GRACE_MS = 60_000;

export function shouldUseRollups(filter: TenantFilter, now: number = Date.now()): boolean {
  if (filter.build) return false;
  if (filter.since == null) return false;
  const retentionMs = (filter.retentionDays ?? 30) * DAY_MS;
  return now - filter.since > retentionMs + ROLLUP_BOUNDARY_GRACE_MS;
}

export function sinceDayString(sinceMs: number): string {
  return new Date(sinceMs).toISOString().slice(0, 10);
}

export function buildEventsWhere(filter: TenantFilter): { clause: string; params: unknown[] } {
  const clauses = ["app_id = ?"];
  const params: unknown[] = [filter.appId];
  if (filter.since != null) {
    clauses.push("ts >= ?");
    params.push(filter.since);
  }
  if (filter.build) {
    clauses.push("build = ?");
    params.push(filter.build);
  }
  return { clause: clauses.join(" AND "), params };
}
