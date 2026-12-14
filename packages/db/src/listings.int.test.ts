import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPool, getListing, migrate, searchListings, seed, withTenant, type ListingSearchFilters } from "./index.js";
import { DUBAI_HILLS, TENANT_A, TENANT_B } from "./seed.js";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
const pool = createPool(process.env.DATABASE_URL);

beforeAll(async () => {
  await migrate(pool);
  await seed(pool);
});
afterAll(() => pool.end());

// The example buyer: Dubai Hills, AED 1-2M, assumed 5 km radius.
const base: ListingSearchFilters = {
  ...DUBAI_HILLS,
  radiusMeters: 5000,
  purpose: "SALE",
  minPriceFils: 1_000_000_00,
  maxPriceFils: 2_000_000_00,
  limit: 20,
};

const titles = async (tenantId: string, filters: Partial<ListingSearchFilters> = {}) =>
  (await withTenant(pool, tenantId, (db) => searchListings(db, tenantId, { ...base, ...filters }))).map((l) => l.title);

describe("searchListings", () => {
  it("returns available, in-budget sale listings within the radius, nearest first", async () => {
    const results = await withTenant(pool, TENANT_A, (db) => searchListings(db, TENANT_A, base));
    expect(results.map((l) => l.title)).toEqual([
      "1BR apartment, park view", // 0.5 km
      "2BR apartment, near mall", // 1.5 km
      "2BR apartment at max budget", // 2 km, exactly AED 2M: the budget is inclusive
      "Studio, edge of radius", // 4.8 km
    ]);
    const distances = results.map((l) => l.distanceMeters!);
    expect(distances).toEqual([...distances].sort((a, b) => a - b));
    expect(distances.at(-1)).toBeLessThanOrEqual(5000);
  });

  it("excludes sold listings (availability)", async () => {
    expect(await titles(TENANT_A)).not.toContain("2BR apartment (sold)");
  });

  it("respects the budget", async () => {
    expect(await titles(TENANT_A, { maxPriceFils: 1_500_000_00 })).toEqual(["1BR apartment, park view", "Studio, edge of radius"]);
    expect(await titles(TENANT_A, { minPriceFils: undefined, maxPriceFils: undefined })).toContain("3BR townhouse");
  });

  it("respects the radius", async () => {
    expect(await titles(TENANT_A, { radiusMeters: 1000 })).toEqual(["1BR apartment, park view"]);
    expect(await titles(TENANT_A, { radiusMeters: 5500 })).toContain("1BR apartment, just outside radius");
  });

  it("filters by purpose and bedrooms", async () => {
    expect(await titles(TENANT_A, { purpose: "RENT", minPriceFils: undefined, maxPriceFils: undefined })).toEqual([
      "1BR apartment for rent",
    ]);
    expect(await titles(TENANT_A, { bedrooms: 0 })).toEqual(["Studio, edge of radius"]);
  });

  it("never returns another tenant's listings", async () => {
    expect(await titles(TENANT_B)).toEqual(["Tenant B 2BR apartment"]);
    expect(await titles(TENANT_A)).not.toContain("Tenant B 2BR apartment");
  });
});

describe("tenant isolation (RLS safety net)", () => {
  it("hides other tenants' rows even if a repository is given the wrong tenant id", async () => {
    // Session is tenant B, but the (buggy) caller asks for tenant A's listings.
    const rows = await withTenant(pool, TENANT_B, (db) => searchListings(db, TENANT_A, base));
    expect(rows).toEqual([]);
  });

  it("returns null for another tenant's listing id", async () => {
    const { rows } = await pool.query("SELECT id FROM listings WHERE tenant_id = $1 LIMIT 1", [TENANT_B]);
    const otherTenantsId = rows[0].id as string;
    expect(await withTenant(pool, TENANT_A, (db) => getListing(db, TENANT_A, otherTenantsId))).toBeNull();
    expect(await withTenant(pool, TENANT_B, (db) => getListing(db, TENANT_B, otherTenantsId))).not.toBeNull();
  });

  it("shows nothing at all when no tenant is set", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE estateswarm_app");
      const { rows } = await client.query("SELECT count(*)::int AS n FROM listings");
      expect(rows[0].n).toBe(0);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
});
