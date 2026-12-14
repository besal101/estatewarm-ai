import { describe, expect, it } from "vitest";
import { signToken, verifyToken } from "./token.js";

const secret = "test-only-secret-at-least-32-characters";
const claims = { userId: crypto.randomUUID(), tenantId: crypto.randomUUID() };

describe("auth token", () => {
  it("round-trips valid claims", () => {
    expect(verifyToken(signToken(claims, secret), secret)).toMatchObject(claims);
  });

  it("rejects a token signed with another secret", () => {
    expect(verifyToken(signToken(claims, "another-secret-that-is-32-characters!!"), secret)).toBeNull();
  });

  it("rejects a token whose claims were edited (e.g. tenant swapped)", () => {
    const [, signature] = signToken(claims, secret).split(".");
    const forged = Buffer.from(JSON.stringify({ ...claims, tenantId: crypto.randomUUID(), exp: 9e9 })).toString("base64url");
    expect(verifyToken(`${forged}.${signature}`, secret)).toBeNull();
  });

  it("rejects an expired token", () => {
    const token = signToken(claims, secret, 60, Date.now() - 120_000);
    expect(verifyToken(token, secret)).toBeNull();
  });

  it("rejects garbage", () => {
    expect(verifyToken("", secret)).toBeNull();
    expect(verifyToken("a.b.c", secret)).toBeNull();
  });
});
