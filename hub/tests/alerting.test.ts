import { describe, expect, it } from "vitest";
import { formatStructuredLog, sendAlert } from "../shared/alerting";

describe("structured logging and redacted alert webhook", () => {
  it("redacts auth headers, cookies, plaintext keys, tokens, and raw event payloads", () => {
    const line = formatStructuredLog({
      severity: "warn",
      kind: "auth_failure",
      message: "Rejected Bearer plh_0123456789abcdef0123456789abcdef token ghp_secret999",
      meta: {
        authorization: "Bearer super-secret",
        cookie: "CF_Authorization=eyJabc",
        rawBody: '{"events":[]}',
        events: [{ type: "click" }],
        safeCount: 42,
      },
    });

    expect(line).not.toContain("plh_0123456789abcdef");
    expect(line).not.toContain("ghp_secret999");
    expect(line).not.toContain("super-secret");
    expect(line).not.toContain("CF_Authorization");
    expect(line).toContain('"safeCount":42');
    expect(line).toContain("[REDACTED]");
  });

  it("surfaces unconfigured webhook cleanly and delivers redacted payload when configured", async () => {
    const unconfigured = await sendAlert({}, {
      severity: "info",
      kind: "health",
      message: "test",
    });
    expect(unconfigured).toEqual({ delivered: false, reason: "webhook_unconfigured" });

    let postedBody = "";
    const delivered = await sendAlert(
      { ALERT_WEBHOOK_URL: "https://hooks.example.com/polishd" },
      {
        severity: "critical",
        kind: "ingest_error",
        message: "Failed with plh_aaaaaaaaaaaaaaaaaaaaaaaa",
      },
      async (_url, init) => {
        postedBody = String(init?.body ?? "");
        return new Response("ok", { status: 200 });
      },
    );
    expect(delivered).toEqual({ delivered: true });
    expect(postedBody).not.toContain("plh_aaaaaaaaaaaaaaaaaaaaaaaa");
    expect(postedBody).toContain("[REDACTED]");
  });
});
