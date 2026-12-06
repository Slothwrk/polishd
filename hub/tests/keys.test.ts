import { describe, expect, test } from "vitest";
import {
  constantTimeEqualHex,
  generateIngestKey,
  hashIngestKey,
  keyPrefix,
} from "../shared/keys";

describe("ingest key cryptography", () => {
  test("generates plh_ + 64 lowercase hex keys with 12-char prefix and sha256 digest", async () => {
    const a = await generateIngestKey();
    const b = await generateIngestKey();

    expect(a.plaintext).toMatch(/^plh_[0-9a-f]{64}$/);
    expect(b.plaintext).toMatch(/^plh_[0-9a-f]{64}$/);
    expect(a.plaintext).not.toBe(b.plaintext);
    expect(a.prefix).toBe(a.plaintext.slice(0, 12));
    expect(keyPrefix(a.plaintext)).toBe(a.prefix);
    expect(a.sha256Hex).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashIngestKey(a.plaintext)).toBe(a.sha256Hex);
  });

  test("constantTimeEqualHex handles matches, mismatches, and length mismatches", () => {
    expect(constantTimeEqualHex("abcdef", "abcdef")).toBe(true);
    expect(constantTimeEqualHex("abcdef", "abcdee")).toBe(false);
    expect(constantTimeEqualHex("abcdef", "abcde")).toBe(false);
    expect(constantTimeEqualHex("", "")).toBe(true);
  });
});
