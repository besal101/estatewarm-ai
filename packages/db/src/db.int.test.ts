import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPool, migrate, seed } from "./index.js";
import { TENANT_A, TENANT_B } from "./seed.js";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set. Start PostGIS and copy .env.example to .env.");
const pool = createPool(process.env.DATABASE_URL);

beforeAll(async () => {
  // Run both twice: they must be safe to repeat.
  await migrate(pool);
  expect(await migrate(pool)).toEqual([]);
  await seed(pool);
  await seed(pool);
});
afterAll(() => pool.end());

describe("database", () => {
  it("is healthy with PostGIS installed", async () => {
    const { rows } = await pool.query("SELECT postgis_version() AS v");
    expect(rows[0].v).toBeTruthy();
  });

  it("seeds each tenant once", async () => {
    const { rows } = await pool.query(
      "SELECT tenant_id, count(*)::int AS n FROM listings WHERE source_ref = 'seed:fictional' GROUP BY tenant_id ORDER BY tenant_id",
    );
    expect(rows).toEqual([
      { tenant_id: TENANT_A, n: 18 },
      { tenant_id: TENANT_B, n: 1 },
    ]);
  });

  it("rejects a listing that points at another tenant's community", async () => {
    await expect(
      pool.query(
        `INSERT INTO listings (tenant_id, community_id, title, price_fils, purpose, status, property_type, location)
         VALUES ($1, $2, 'cross-tenant', 1, 'SALE', 'AVAILABLE', 'APARTMENT', ST_MakePoint(55, 25)::geography)`,
        [TENANT_A, "b0000000-0000-4000-8000-000000000101"],
      ),
    ).rejects.toThrow(/foreign key/);
  });
});
