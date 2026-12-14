import type { Pool } from "@estateswarm/db";

// Development only: find a seeded user's membership by email. Runs as the table owner (no tenant yet).
// shortcut: no password; replace with a real identity provider (OIDC) before any shared deployment.
export async function findDevMembership(pool: Pool, email: string) {
  const { rows } = await pool.query<{ user_id: string; tenant_id: string; role: string; display_name: string }>(
    `SELECT m.user_id, m.tenant_id, m.role, u.display_name
     FROM users u JOIN memberships m ON m.user_id = u.id WHERE u.email = $1`,
    [email],
  );
  if (rows.length > 1) throw new Error(`${email} belongs to several tenants; dev login does not handle that yet`);
  return rows[0] ?? null;
}
