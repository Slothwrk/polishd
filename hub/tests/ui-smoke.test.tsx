import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { apiRequest } from "../src/api-client";
import { ConfirmDangerDialog } from "../src/components/ConfirmDangerDialog";
import { KeyCreateDialog } from "../src/components/KeyCreateDialog";
import { matchRoute } from "../src/router";

describe("Hub UI routing, API client CSRF header, and secret dialogs", () => {
  it("matches fleet, app analytics, admin, privacy, design, and 404 routes", () => {
    expect(matchRoute("/")).toEqual({ kind: "fleet" });
    expect(matchRoute("/apps/app_123")).toEqual({ kind: "analytics", appId: "app_123" });
    expect(matchRoute("/apps/app_123/admin")).toEqual({ kind: "admin", appId: "app_123" });
    expect(matchRoute("/apps/app_123/privacy")).toEqual({ kind: "privacy", appId: "app_123" });
    expect(matchRoute("/apps/app_123/design")).toEqual({ kind: "design", appId: "app_123" });
    expect(matchRoute("/unknown/path")).toEqual({ kind: "not_found" });
  });

  it("attaches X-Polishd-Request: 1 on mutations only", async () => {
    const seen: Array<{ method: string; csrf: string | null }> = [];
    const fakeFetch: typeof fetch = async (_input, init) => {
      const headers = new Headers(init?.headers);
      seen.push({
        method: init?.method ?? "GET",
        csrf: headers.get("X-Polishd-Request"),
      });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    await apiRequest("/api/apps", { method: "GET" }, fakeFetch);
    await apiRequest("/api/apps", { method: "POST", body: "{}" }, fakeFetch);
    await apiRequest("/api/apps/a1", { method: "PATCH", body: "{}" }, fakeFetch);

    expect(seen).toEqual([
      { method: "GET", csrf: null },
      { method: "POST", csrf: "1" },
      { method: "PATCH", csrf: "1" },
    ]);
  });

  it("renders plaintext ingest key only while open and omits it once dismissed", () => {
    const secret = "plh_" + "a".repeat(64);
    const openHtml = renderToStaticMarkup(
      <KeyCreateDialog plaintext={secret} onDismiss={() => {}} />,
    );
    expect(openHtml).toContain(secret);
    expect(openHtml).toContain("Copy key");

    const closedHtml = renderToStaticMarkup(
      <KeyCreateDialog plaintext={null} onDismiss={() => {}} />,
    );
    expect(closedHtml).toBe("");
    expect(closedHtml).not.toContain(secret);

    const confirmHtml = renderToStaticMarkup(
      <ConfirmDangerDialog
        open={true}
        title="Revoke ingest key?"
        description="Stops auth immediately"
        confirmLabel="Revoke key"
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(confirmHtml).toContain("Revoke ingest key?");
    expect(confirmHtml).toContain("Revoke key");
  });
});
