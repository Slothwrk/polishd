import { buildAuditStatement } from "./audit";
import { createAppsRepo } from "./repositories/apps";

export interface SnapshotRequestInput {
  origin: string;
  routes: string[];
  devices?: string[];
  themes?: string[];
}

export interface SnapshotRunStatus {
  id: string;
  appId: string;
  origin: string;
  status: string;
  requestedRoutes: string[];
  createdAt: number;
  completedAt: number | null;
  errorReason: string | null;
  snapshots: Array<{
    id: string;
    route: string;
    device: string;
    theme: string;
    status: string;
    width: number | null;
    height: number | null;
    failureReason: string | null;
  }>;
}

export interface SnapshotQueueMessage {
  kind: "snapshot";
  runId: string;
  appId: string;
  actor: string;
  origin: string;
  routes: string[];
  devices: string[];
  themes: string[];
}

export interface SnapshotEnv {
  DB: D1Database;
  BUCKET: R2Bucket;
  JOBS_QUEUE: Queue;
  SHOTS_SERVICE_URL?: string;
  SHOTS_SERVICE_SECRET?: string;
}

export class SnapshotRequestError extends Error {
  constructor(
    public status: number,
    public reason: string,
  ) {
    super(reason);
  }
}

export async function requestSnapshots(
  env: SnapshotEnv,
  appId: string,
  actor: string,
  input: SnapshotRequestInput,
  now: number = Date.now(),
): Promise<{ runId: string }> {
  const appsRepo = createAppsRepo(env.DB);
  const app = await appsRepo.getById(appId);
  if (!app) throw new SnapshotRequestError(404, "not_found");
  if (!app.enabled || app.settings.snapshotsEnabled === false) {
    throw new SnapshotRequestError(403, "snapshots_disabled");
  }

  const normalizedOrigin = input.origin.trim().replace(/\/+$/, "");
  if (!app.origins.includes(normalizedOrigin)) {
    throw new SnapshotRequestError(403, "origin_not_registered");
  }

  const routes = input.routes
    .map((r) => r.trim().split(/[?#]/)[0] || "/")
    .filter((r) => r.startsWith("/"))
    .slice(0, 10);
  if (routes.length === 0) {
    throw new SnapshotRequestError(400, "no_valid_routes");
  }

  const devices = (input.devices?.length ? input.devices : ["desktop"]).slice(0, 3);
  const themes = (input.themes?.length ? input.themes : ["light"]).slice(0, 2);
  const runId = `snaprun_${crypto.randomUUID().replace(/-/g, "")}`;

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO snapshot_runs (id, app_id, actor, origin, status, requested_routes, created_at)
       VALUES (?, ?, ?, ?, 'queued', ?, ?)`,
    ).bind(runId, appId, actor, normalizedOrigin, JSON.stringify(routes), now),
    buildAuditStatement(env.DB, {
      actor,
      action: "snapshot.run",
      appId,
      targetType: "snapshot_run",
      targetId: runId,
      meta: { origin: normalizedOrigin, routes },
      createdAt: now,
    }),
  ]);

  const msg: SnapshotQueueMessage = {
    kind: "snapshot",
    runId,
    appId,
    actor,
    origin: normalizedOrigin,
    routes,
    devices,
    themes,
  };
  await env.JOBS_QUEUE.send(msg);

  return { runId };
}

export async function getSnapshotRun(
  env: Pick<SnapshotEnv, "DB">,
  appId: string,
  runId: string,
): Promise<SnapshotRunStatus | null> {
  const run = await env.DB.prepare(
    `SELECT id, app_id, origin, status, requested_routes, created_at, completed_at, error_reason
     FROM snapshot_runs WHERE id = ? AND app_id = ?`,
  )
    .bind(runId, appId)
    .first<{
      id: string;
      app_id: string;
      origin: string;
      status: string;
      requested_routes: string;
      created_at: number;
      completed_at: number | null;
      error_reason: string | null;
    }>();
  if (!run) return null;

  const { results: shots } = await env.DB.prepare(
    `SELECT id, route, device, theme, status, width, height, failure_reason
     FROM snapshots WHERE run_id = ? AND app_id = ? ORDER BY created_at ASC`,
  )
    .bind(runId, appId)
    .all<{
      id: string;
      route: string;
      device: string;
      theme: string;
      status: string;
      width: number | null;
      height: number | null;
      failure_reason: string | null;
    }>();

  return {
    id: run.id,
    appId: run.app_id,
    origin: run.origin,
    status: run.status,
    requestedRoutes: JSON.parse(run.requested_routes) as string[],
    createdAt: run.created_at,
    completedAt: run.completed_at,
    errorReason: run.error_reason,
    snapshots: shots.map((s) => ({
      id: s.id,
      route: s.route,
      device: s.device,
      theme: s.theme,
      status: s.status,
      width: s.width,
      height: s.height,
      failureReason: s.failure_reason,
    })),
  };
}
