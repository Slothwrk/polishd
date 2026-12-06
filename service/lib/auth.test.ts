import { describe, expect, it } from "vitest";
import { verifyShotsServiceAuth } from "./auth.ts";

describe("verifyShotsServiceAuth", () => {
  it("allows requests when SHOTS_SERVICE_SECRET is not configured", () => {
    const req = new Request("https://shots.example.com/api/v1/shoot", { method: "POST" });
    expect(verifyShotsServiceAuth(req, undefined)).toBe(true);
    expect(verifyShotsServiceAuth(req, "")).toBe(true);
  });

  it("rejects missing or wrong Bearer token when SHOTS_SERVICE_SECRET is set", () => {
    const noAuth = new Request("https://shots.example.com/api/v1/shoot", { method: "POST" });
    const wrong = new Request("https://shots.example.com/api/v1/shoot", {
      method: "POST",
      headers: { authorization: "Bearer wrong-secret" },
    });
    expect(verifyShotsServiceAuth(noAuth, "expected-secret")).toBe(false);
    expect(verifyShotsServiceAuth(wrong, "expected-secret")).toBe(false);
  });

  it("accepts matching Bearer token", () => {
    const ok = new Request("https://shots.example.com/api/v1/shoot", {
      method: "POST",
      headers: { authorization: "Bearer expected-secret" },
    });
    expect(verifyShotsServiceAuth(ok, "expected-secret")).toBe(true);
  });
});
