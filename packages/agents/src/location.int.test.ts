import type { Requirements } from "@estateswarm/contracts";
import { createPool, migrate, seed } from "@estateswarm/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createInventorySource, geoAgent } from "./research.js";

const TENANT_A = "a0000000-0000-4000-8000-000000000001";
const pool = createPool(process.env.DATABASE_URL!);
beforeAll(async () => {
  await migrate(pool);
  await seed(pool);
});
afterAll(() => pool.end());

const REQ: Requirements = {
  intent: "BUY",
  location: "Dubai hills", // the casing buyers actually type
  minBudgetFils: 100_000_000,
  maxBudgetFils: 200_000_000,
  radiusMeters: 5000,
  currency: "AED",
  mandatoryPreferences: [],
  version: 1,
};

describe("location resolution", () => {
  it("uses the brokerage's own community, not a maps provider that answers with the city centre", async () => {
    const cityCentre = { resolve: async () => ({ name: "Dubai", lon: 55.2708, lat: 25.2048, evidence: { source: "wrong", sourceId: "x", observedAt: new Date().toISOString() } }) };
    const deps = { inventory: createInventorySource(pool), maps: cityCentre, market: { searchComparables: async () => [] } };
    const { data } = await geoAgent(deps, TENANT_A, REQ);
    expect(data.location.name).toBe("Dubai Hills");
    expect(data.listings.map((l) => l.title)).toContain("1BR apartment, park view");
    expect(data.listings.map((l) => l.title)).not.toContain("Studio, boulevard view"); // Downtown is 11 km away
  });

  it("falls back to the maps provider for places the brokerage has no community for", async () => {
    const maps = { resolve: async () => ({ name: "Elsewhere", lon: 55.14, lat: 25.08, evidence: { source: "m", sourceId: "y", observedAt: new Date().toISOString() } }) };
    const deps = { inventory: createInventorySource(pool), maps, market: { searchComparables: async () => [] } };
    const { data } = await geoAgent(deps, TENANT_A, { ...REQ, location: "Somewhere else" });
    expect(data.location.name).toBe("Elsewhere");
  });
});
