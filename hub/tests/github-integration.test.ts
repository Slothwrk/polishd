import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { applyInitialSchema } from "../shared/db";
import { fileGithubIssue } from "../shared/github";
import { createAppsRepo } from "../shared/repositories/apps";

describe("opt-in GitHub issue filing", () => {
  beforeEach(async () => {
    await applyInitialSchema(env.DB);
  });

  it("rejects when token missing or repo not in allowlist, and redacts secrets from issue body", async () => {
    const apps = createAppsRepo(env.DB);
    const app = await apps.create({
      slug: "gh-app",
      name: "GH App",
      origins: ["https://gh.example.com"],
      settings: { githubRepos: ["Slothwrk/polishd"] },
    });

    await expect(
      fileGithubIssue({ DB: env.DB }, app.id, "owner@example.com", {
        repo: "Slothwrk/polishd",
        title: "Test",
        body: "Body",
      }),
    ).rejects.toMatchObject({ status: 403, reason: "github_disabled" });

    await expect(
      fileGithubIssue({ DB: env.DB, GITHUB_TOKEN: "ghp_secret123" }, app.id, "owner@example.com", {
        repo: "evil/repo",
        title: "Test",
        body: "Body",
      }),
    ).rejects.toMatchObject({ status: 403, reason: "repo_not_allowed" });

    let sentBody = "";
    const fakeFetch: typeof fetch = async (_url, init) => {
      sentBody = String(init?.body ?? "");
      return new Response(
        JSON.stringify({ html_url: "https://github.com/Slothwrk/polishd/issues/99", number: 99 }),
        { status: 201, headers: { "content-type": "application/json" } },
      );
    };

    const created = await fileGithubIssue(
      { DB: env.DB, GITHUB_TOKEN: "ghp_secret123" },
      app.id,
      "owner@example.com",
      {
        repo: "Slothwrk/polishd",
        title: "Fix dead click",
        body: "Leaked key plh_0123456789abcdef0123456789abcdef, github_pat_11ABC_secret, and Bearer tok123",
      },
      fakeFetch,
    );

    expect(created.issueNumber).toBe(99);
    expect(sentBody).not.toContain("plh_0123456789abcdef");
    expect(sentBody).not.toContain("github_pat_11ABC_secret");
    expect(sentBody).not.toContain("tok123");
    expect(sentBody).toContain("[REDACTED]");
  });
});
