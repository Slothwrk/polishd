import { getOverview } from "./analytics/overview";
import { getPageStats } from "./analytics/pages";
import { buildAuditStatement } from "./audit";
import { createAppsRepo } from "./repositories/apps";
import { rebuildDailyRollups } from "./rollups";

export interface AiReviewInput {
  scope?: string;
}

export interface AiRunStatus {
  id: string;
  appId: string;
  provider: string;
  model: string;
  status: string;
  output: unknown;
  createdAt: number;
  completedAt: number | null;
  errorReason: string | null;
}

export interface AiReviewQueueMessage {
  kind: "ai_review";
  runId: string;
  appId: string;
  actor: string;
  scope: string;
}

export interface AiEnv {
  DB: D1Database;
  JOBS_QUEUE: Queue;
  AI_API_KEY?: string;
  AI_PROVIDER?: string;
  AI_MODEL?: string;
}

export class AiRequestError extends Error {
  constructor(
    public status: number,
    public reason: string,
  ) {
    super(reason);
  }
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

export async function runAiReview(
  env: AiEnv,
  appId: string,
  actor: string,
  input: AiReviewInput = {},
  now: number = Date.now(),
): Promise<{ runId: string }> {
  const appsRepo = createAppsRepo(env.DB);
  const app = await appsRepo.getById(appId);
  if (!app) throw new AiRequestError(404, "not_found");
  if (!env.AI_API_KEY?.trim() || app.settings.aiEnabled !== true) {
    throw new AiRequestError(403, "ai_disabled");
  }

  const provider = env.AI_PROVIDER?.trim() || "gemini";
  const model = env.AI_MODEL?.trim() || "gemini-2.5-flash";
  const scope = input.scope?.trim() || "30d";
  const runId = `airun_${crypto.randomUUID().replace(/-/g, "")}`;
  const inputHash = await sha256Hex(`${appId}:${scope}:${now}`);

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO ai_runs (id, app_id, actor, provider, model, status, input_hash, created_at)
       VALUES (?, ?, ?, ?, ?, 'queued', ?, ?)`,
    ).bind(runId, appId, actor, provider, model, inputHash, now),
    buildAuditStatement(env.DB, {
      actor,
      action: "ai.run",
      appId,
      targetType: "ai_run",
      targetId: runId,
      meta: { provider, model, scope },
      createdAt: now,
    }),
  ]);

  const msg: AiReviewQueueMessage = {
    kind: "ai_review",
    runId,
    appId,
    actor,
    scope,
  };
  await env.JOBS_QUEUE.send(msg);
  return { runId };
}

export async function getAiRun(
  env: Pick<AiEnv, "DB">,
  appId: string,
  runId: string,
): Promise<AiRunStatus | null> {
  const row = await env.DB.prepare(
    `SELECT id, app_id, provider, model, status, output_json, created_at, completed_at, error_reason
     FROM ai_runs WHERE id = ? AND app_id = ?`,
  )
    .bind(runId, appId)
    .first<{
      id: string;
      app_id: string;
      provider: string;
      model: string;
      status: string;
      output_json: string | null;
      created_at: number;
      completed_at: number | null;
      error_reason: string | null;
    }>();
  if (!row) return null;

  return {
    id: row.id,
    appId: row.app_id,
    provider: row.provider,
    model: row.model,
    status: row.status,
    output: row.output_json ? JSON.parse(row.output_json) : null,
    createdAt: row.created_at,
    completedAt: row.completed_at,
    errorReason: row.error_reason,
  };
}

const PATH_SECRET_PATTERNS = [
  /plh_[0-9a-f]{16,}/gi,
  /gh[pousr]_[A-Za-z0-9_]+/g,
  /github_pat_[A-Za-z0-9_]+/g,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]+)?/g,
];

function redactPathSegment(segment: string): string {
  for (const re of PATH_SECRET_PATTERNS) {
    if (re.test(segment)) {
      re.lastIndex = 0;
      return "[REDACTED]";
    }
    re.lastIndex = 0;
  }
  // Redact long high-entropy token-like path segments (e.g., 24+ hex/base64url chars with digits).
  if (segment.length >= 24 && /^[A-Za-z0-9_-]+$/.test(segment) && /\d/.test(segment)) {
    return "[REDACTED]";
  }
  return segment;
}

export function redactAnalyticsPath(path: string): string {
  const clean = path.split(/[?#]/)[0] || "/";
  return clean
    .split("/")
    .map((seg) => (seg ? redactPathSegment(seg) : seg))
    .join("/") || "/";
}

/**
 * Builds a privacy-redacted analytics summary prompt (zero secrets, IPs, cookies,
 * token-like URL path segments, or raw ingest keys) for the AI provider.
 */
export async function buildRedactedAiPrompt(
  db: D1Database,
  appId: string,
  scope: string,
): Promise<string> {
  const appsRepo = createAppsRepo(db);
  const app = await appsRepo.getById(appId);
  const retentionDays = app?.retentionDays;
  const days = scope === "7d" ? 7 : 30;
  const now = Date.now();
  const since = now - days * 86_400_000;
  if (retentionDays !== undefined && days > retentionDays) {
    // Refresh today's rollup so fresh same-day activity is included in rollup-backed AI reviews.
    await rebuildDailyRollups({ DB: db }, new Date(now).toISOString().slice(0, 10), now);
  }
  const [overview, pages] = await Promise.all([
    getOverview(db, { appId, since, retentionDays }),
    getPageStats(db, { appId, since, retentionDays }, 10),
  ]);
  return JSON.stringify({
    scope,
    overview,
    topPages: pages.pages.map((p) => ({ ...p, path: redactAnalyticsPath(p.path) })),
  });
}
