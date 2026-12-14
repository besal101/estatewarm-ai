import pg from "pg";

export function createPool(connectionString: string): pg.Pool {
  // Fail in 5s instead of hanging forever when the database is down.
  return new pg.Pool({ connectionString, connectionTimeoutMillis: 5000 });
}

// Run `fn` inside BEGIN/COMMIT. Any error rolls everything back.
export async function withTransaction<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

// Run `fn` in a transaction that can only see `tenantId`'s rows (enforced by RLS, see migration 002).
// Use this for every request-driven query. Never take tenantId from user or model input:
// it comes from the verified auth token.
export async function withTenant<T>(pool: pg.Pool, tenantId: string, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  return withTransaction(pool, async (client) => {
    await client.query("SET LOCAL ROLE estateswarm_app");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]); // true = this transaction only
    return fn(client);
  });
}
