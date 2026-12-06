import { buildAuditStatement } from "./audit";
import { createAppsRepo } from "./repositories/apps";

export interface GithubEnv {
  DB: D1Database;
  GITHUB_TOKEN?: string;
}

export interface FileGithubIssueInput {
  repo: string;
  title: string;
  body: string;
  labels?: string[];
}

export class GithubIntegrationError extends Error {
  constructor(
    public status: number,
    public reason: string,
  ) {
    super(reason);
  }
}

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SECRET_PATTERNS = [
  /plh_[0-9a-f]{16,}/i,
  /Bearer\s+\S+/i,
  /gh[pousr]_[A-Za-z0-9_]+/,
  /github_pat_[A-Za-z0-9_]+/,
];

function redactSecrets(text: string): string {
  let out = text;
  for (const re of SECRET_PATTERNS) {
    out = out.replace(new RegExp(re.source, "gi"), "[REDACTED]");
  }
  return out;
}

export async function fileGithubIssue(
  env: GithubEnv,
  appId: string,
  actor: string,
  input: FileGithubIssueInput,
  fetchImpl: typeof fetch = fetch,
): Promise<{ issueUrl: string; issueNumber: number }> {
  const token = env.GITHUB_TOKEN?.trim();
  if (!token) {
    throw new GithubIntegrationError(403, "github_disabled");
  }

  const appsRepo = createAppsRepo(env.DB);
  const app = await appsRepo.getById(appId);
  if (!app) {
    throw new GithubIntegrationError(404, "not_found");
  }

  const allowedRepos = Array.isArray(app.settings.githubRepos)
    ? (app.settings.githubRepos as unknown[]).filter((r): r is string => typeof r === "string")
    : [];
  const repo = input.repo.trim();
  if (!REPO_RE.test(repo) || !allowedRepos.includes(repo)) {
    throw new GithubIntegrationError(403, "repo_not_allowed");
  }

  const safeTitle = redactSecrets(input.title.trim()).slice(0, 180);
  const safeBody = redactSecrets(input.body.trim()).slice(0, 8000);
  if (!safeTitle || !safeBody) {
    throw new GithubIntegrationError(400, "invalid_issue_payload");
  }

  const res = await fetchImpl(`https://api.github.com/repos/${repo}/issues`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "content-type": "application/json",
      "user-agent": "polishd-hub",
    },
    body: JSON.stringify({
      title: safeTitle,
      body: safeBody,
      ...(input.labels?.length ? { labels: input.labels.slice(0, 5) } : {}),
    }),
  });

  if (!res.ok) {
    throw new GithubIntegrationError(502, `github_upstream_${res.status}`);
  }

  const created = (await res.json()) as { html_url: string; number: number };
  await buildAuditStatement(env.DB, {
    actor,
    action: "app.update",
    appId,
    targetType: "github_issue",
    targetId: `${repo}#${created.number}`,
    meta: { repo, issueNumber: created.number },
  }).run();

  return { issueUrl: created.html_url, issueNumber: created.number };
}
