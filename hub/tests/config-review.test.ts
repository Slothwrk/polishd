import { describe, expect, it } from "vitest";
import dashboardConfigRaw from "../wrangler.dashboard.jsonc?raw";
import ingestConfigRaw from "../wrangler.ingest.jsonc?raw";

function parseJsonc(raw: string): Record<string, unknown> {
  const stripped = raw.replace(/^\s*\/\/.*$/gm, "");
  return JSON.parse(stripped) as Record<string, unknown>;
}

describe("wrangler config security and secret-isolation review", () => {
  const ingest = parseJsonc(ingestConfigRaw);
  const dashboard = parseJsonc(dashboardConfigRaw);

  it("enforces compatibility_date and explicit observability head_sampling_rate", () => {
    expect(typeof ingest.compatibility_date).toBe("string");
    expect(typeof dashboard.compatibility_date).toBe("string");

    const ingestObs = ingest.observability as {
      enabled: boolean;
      logs: { head_sampling_rate: number };
    };
    const dashObs = dashboard.observability as {
      enabled: boolean;
      logs: { head_sampling_rate: number };
    };
    expect(ingestObs.enabled).toBe(true);
    expect(ingestObs.logs.head_sampling_rate).toBe(0.1);
    expect(dashObs.enabled).toBe(true);
    expect(dashObs.logs.head_sampling_rate).toBe(1);
  });

  it("enforces ingest worker isolation: no Durable Objects, no Queues, no dashboard secrets", () => {
    expect(ingest.durable_objects).toBeUndefined();
    expect(ingest.queues).toBeUndefined();
    expect(ingestConfigRaw).not.toMatch(
      /CF_ACCESS_AUD|CF_ACCESS_TEAM_DOMAIN|OWNER_EMAILS|AI_API_KEY|GITHUB_TOKEN|SHOTS_SERVICE_SECRET/,
    );
  });

  it("contains zero hardcoded secrets, plaintext keys, or hardcoded owner emails in either config", () => {
    for (const raw of [ingestConfigRaw, dashboardConfigRaw]) {
      expect(raw).not.toMatch(/plh_[0-9a-f]{16,}/i);
      expect(raw).not.toMatch(/gh[pousr]_[A-Za-z0-9_]+/);
      expect(raw).not.toMatch(/AIza[0-9A-Za-z_-]{10,}/);
      expect(raw).not.toMatch(/@[a-z0-9.-]+\.[a-z]{2,}/i);
    }
  });
});
