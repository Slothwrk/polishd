import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { verifyShotsServiceAuth } from "./auth.ts";

describe("verifyShotsServiceAuth", () => {
  it("allows requests when SHOTS_SERVICE_SECRET is not configured", () => {
    const req = new Request("https://shots.example.com/api/v1/shoot", { method: "POST" });
    assert.equal(verifyShotsServiceAuth(req, undefined), true);
    assert.equal(verifyShotsServiceAuth(req, ""), true);
  });

  it("rejects missing or wrong Bearer token when SHOTS_SERVICE_SECRET is set", () => {
    const noAuth = new Request("https://shots.example.com/api/v1/shoot", { method: "POST" });
    const wrong = new Request("https://shots.example.com/api/v1/shoot", {
      method: "POST",
      headers: { authorization: "Bearer wrong-secret" },
    });
    assert.equal(verifyShotsServiceAuth(noAuth, "expected-secret"), false);
    assert.equal(verifyShotsServiceAuth(wrong, "expected-secret"), false);
  });

  it("accepts matching Bearer token", () => {
    const ok = new Request("https://shots.example.com/api/v1/shoot", {
      method: "POST",
      headers: { authorization: "Bearer expected-secret" },
    });
    assert.equal(verifyShotsServiceAuth(ok, "expected-secret"), true);
  });
});
