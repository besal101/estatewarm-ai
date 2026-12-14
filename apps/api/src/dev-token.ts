// Development helper: prints an access token for a seeded user.
//   pnpm --filter @estateswarm/api dev-token broker-a@example.test
import { loadConfig } from "@estateswarm/config";
import { createPool } from "@estateswarm/db";
import { findDevMembership } from "./auth/dev-login.js";
import { signToken } from "./auth/token.js";

const config = loadConfig();
if (config.NODE_ENV === "production") throw new Error("dev-token is disabled in production");

const email = process.argv[2];
if (!email) throw new Error("Usage: dev-token <email>");

const pool = createPool(config.DATABASE_URL);
try {
  const membership = await findDevMembership(pool, email);
  if (!membership) throw new Error(`No membership found for ${email}. Did you run pnpm db:seed?`);
  console.log(`# ${email} is ${membership.role} in tenant ${membership.tenant_id}`);
  console.log(signToken({ userId: membership.user_id, tenantId: membership.tenant_id }, config.AUTH_SECRET));
} finally {
  await pool.end();
}
