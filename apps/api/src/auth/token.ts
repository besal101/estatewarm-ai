import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

// A small signed token: base64url(JSON claims) + "." + HMAC-SHA256 signature.
// Like a JWT, but simple enough to read in one go. Only the server knows AUTH_SECRET,
// so only the server can create a valid signature.
// shortcut: no refresh tokens, revocation or real login; swap for an OIDC provider before a pilot (M7).

const ClaimsSchema = z.object({
  userId: z.uuid(),
  tenantId: z.uuid(),
  exp: z.number().int(), // expiry, seconds since 1970
});
export type TokenClaims = z.infer<typeof ClaimsSchema>;

const sign = (payload: string, secret: string) => createHmac("sha256", secret).update(payload).digest("base64url");

export function signToken(
  claims: Omit<TokenClaims, "exp">,
  secret: string,
  ttlSeconds = 8 * 60 * 60,
  now = Date.now(),
): string {
  const payload = Buffer.from(JSON.stringify({ ...claims, exp: Math.floor(now / 1000) + ttlSeconds })).toString("base64url");
  return `${payload}.${sign(payload, secret)}`;
}

// Returns the claims, or null when the token is malformed, tampered with or expired.
export function verifyToken(token: string, secret: string, now = Date.now()): TokenClaims | null {
  const [payload, signature, ...rest] = token.split(".");
  if (!payload || !signature || rest.length > 0) return null;

  // timingSafeEqual: comparing takes the same time wherever the first difference is,
  // so an attacker cannot discover the signature byte by byte from response times.
  const expected = Buffer.from(sign(payload, secret));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;

  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const claims = ClaimsSchema.safeParse(json);
  if (!claims.success || claims.data.exp * 1000 <= now) return null;
  return claims.data;
}
