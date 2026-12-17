export interface HubApp {
  id: string;
  slug: string;
  name: string;
  origins: string[];
  enabled: boolean;
  retentionDays: number;
  captureSampleRate: number;
  createdAt: number;
  updatedAt: number;
  disabledAt: number | null;
}

export interface HubKey {
  id: string;
  appId: string;
  prefix: string;
  createdAt: number;
  rotatedAt: number | null;
  revokedAt: number | null;
  lastUsedAt: number | null;
  active: boolean;
}

export interface OverviewStats {
  totalEvents: number;
  sessions: number;
  sessionsMode: "exact" | "daily_sum";
  pageViews: number;
  rageClicks: number;
  deadClicks: number;
  avgScrollDepth: number;
}

export interface PageStat {
  path: string;
  sessions: number;
  pageViews: number;
  rageClicks: number;
  deadClicks: number;
  avgScrollDepth: number;
}

export interface CaptureHealth {
  appId: string;
  batchesLast24h: number;
  acceptedLast24h: number;
  sampledOutLast24h: number;
  eventsLast24h: number;
  lastBatchAt: number | null;
  lastDoctorProbeAt: number | null;
  alertWebhookConfigured: boolean;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public reason: string,
    public details?: unknown,
  ) {
    super(reason);
  }
}

export async function apiRequest<T>(
  path: string,
  init: RequestInit = {},
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);
  if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
    headers.set("X-Polishd-Request", "1");
    if (init.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
  }
  const res = await fetchImpl(path, { ...init, method, headers, credentials: "same-origin" });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiError(res.status, String(data.reason ?? `HTTP ${res.status}`), data);
  }
  return data as T;
}

export const hubApi = {
  listApps: () => apiRequest<{ ok: true; apps: HubApp[] }>("/api/apps"),
  getApp: (appId: string) => apiRequest<{ ok: true; app: HubApp }>(`/api/apps/${appId}`),
  createApp: (input: {
    slug: string;
    name: string;
    origins: string[];
    retentionDays?: number;
    captureSampleRate?: number;
  }) =>
    apiRequest<{ ok: true; app: HubApp }>("/api/apps", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateApp: (
    appId: string,
    patch: Partial<Pick<HubApp, "name" | "origins" | "retentionDays" | "captureSampleRate">>,
  ) =>
    apiRequest<{ ok: true; app: HubApp }>(`/api/apps/${appId}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  disableApp: (appId: string) =>
    apiRequest<{ ok: true }>(`/api/apps/${appId}/disable`, { method: "POST" }),
  enableApp: (appId: string) =>
    apiRequest<{ ok: true }>(`/api/apps/${appId}/enable`, { method: "POST" }),
  listKeys: (appId: string) => apiRequest<{ ok: true; keys: HubKey[] }>(`/api/apps/${appId}/keys`),
  createKey: (appId: string) =>
    apiRequest<{ ok: true; key: HubKey; plaintext: string }>(`/api/apps/${appId}/keys`, {
      method: "POST",
    }),
  revokeKey: (appId: string, keyId: string) =>
    apiRequest<{ ok: true }>(`/api/apps/${appId}/keys/${keyId}/revoke`, { method: "POST" }),
  rotateKey: (appId: string, keyId: string) =>
    apiRequest<{ ok: true; key: HubKey; plaintext: string; rotatedFromKeyId: string }>(
      `/api/apps/${appId}/keys/${keyId}/rotate`,
      { method: "POST" },
    ),
  getOverview: (appId: string, range = "30d") =>
    apiRequest<{ ok: true; overview: OverviewStats }>(
      `/api/apps/${appId}/analytics/overview?range=${encodeURIComponent(range)}`,
    ),
  getPages: (appId: string, range = "30d") =>
    apiRequest<{ ok: true; sessionsMode: "exact" | "daily_sum"; pages: PageStat[] }>(
      `/api/apps/${appId}/analytics/pages?range=${encodeURIComponent(range)}`,
    ),
  getTrends: (appId: string, range = "30d") =>
    apiRequest<{
      ok: true;
      trends: {
        sessionsMode: "exact" | "daily_sum";
        buckets: Array<{
          day: string;
          sessions: number;
          pageViews: number;
          rageClicks: number;
          deadClicks: number;
          totalEvents: number;
        }>;
      };
    }>(`/api/apps/${appId}/analytics/trends?range=${encodeURIComponent(range)}`),
  getHealth: (appId: string) =>
    apiRequest<{ ok: true; health: CaptureHealth }>(`/api/apps/${appId}/analytics/health`),
  createExport: (appId: string) =>
    apiRequest<{ ok: true; exportId: string }>(`/api/apps/${encodeURIComponent(appId)}/exports`, {
      method: "POST",
    }),
  deleteApp: (appId: string, confirmSlug: string) =>
    apiRequest<{ ok: true }>(`/api/apps/${encodeURIComponent(appId)}/delete`, {
      method: "POST",
      body: JSON.stringify({ confirmSlug }),
    }),
  requestSnapshots: (
    appId: string,
    input: { origin: string; routes: string[]; devices?: string[]; themes?: string[] },
  ) =>
    apiRequest<{ ok: true; runId: string }>(`/api/apps/${encodeURIComponent(appId)}/snapshots`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  runAiReview: (appId: string, scope: "7d" | "30d") =>
    apiRequest<{ ok: true; runId: string }>(`/api/apps/${encodeURIComponent(appId)}/ai`, {
      method: "POST",
      body: JSON.stringify({ scope }),
    }),
};
