import { readdir, readFile } from "node:fs/promises";
import type { Pool } from "pg";
import { withTransaction } from "./pool.js";

const MIGRATIONS_DIR = new URL("../migrations/", import.meta.url);

// Applies every migrations/*.sql file not applied yet, in file-name order.
// Each file runs in its own transaction, so a failing file leaves no half-applied changes.
// Returns the names of the files applied by this call.
export async function migrate(pool: Pool): Promise<string[]> {
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();
  const applied: string[] = [];

  for (const file of files) {
    const sql = await readFile(new URL(file, MIGRATIONS_DIR), "utf8");
    await withTransaction(pool, async (client) => {
      // Stops two processes (say, two deploys) migrating at the same time.
      await client.query("SELECT pg_advisory_xact_lock(hashtext('estateswarm_migrations'))");
      await client.query(
        "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
      );
      const done = await client.query("SELECT 1 FROM schema_migrations WHERE name = $1", [file]);
      if (done.rowCount) return;
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
      applied.push(file);
    });
  }
  return applied;
}
