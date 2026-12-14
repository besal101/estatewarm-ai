import { describe, expect, it } from "vitest";
import { haversineMeters } from "./geo.js";
import { mockMapsProvider } from "./maps.js";
import { mockMarketProvider } from "./market.js";

const DUBAI_HILLS = { lon: 55.2433, lat: 25.1003 };

describe("haversineMeters", () => {
  it("measures about 1 km per 0.009 degrees of latitude", () => {
    const d = haversineMeters(DUBAI_HILLS, { lon: 55.2433, lat: 25.1093 });
    expect(d).toBeGreaterThan(990);
    expect(d).toBeLessThan(1010);
  });
});

describe("mockMapsProvider", () => {
  it("resolves names case- and space-insensitively, with evidence", async () => {
    const r = await mockMapsProvider.resolve("  Dubai   HILLS ");
    expect(r).toMatchObject({ name: "Dubai Hills", ...DUBAI_HILLS, evidence: { source: "mock-maps" } });
  });

  it("resolves aliases", async () => {
    expect((await mockMapsProvider.resolve("JVC"))?.name).toBe("Jumeirah Village Circle");
  });

  it("returns null for unknown places instead of guessing", async () => {
    expect(await mockMapsProvider.resolve("Atlantis underwater city")).toBeNull();
  });
});

describe("mockMarketProvider", () => {
  it("filters by radius and budget and labels the source", async () => {
    const results = await mockMarketProvider.searchComparables({
      ...DUBAI_HILLS,
      radiusMeters: 5000,
      minPriceFils: 1_000_000_00,
      maxPriceFils: 2_000_000_00,
    });
    expect(results.map((c) => c.externalId)).toEqual(["mock-c1", "mock-c2"]); // c3 over budget, c4 in Marina
    expect(results.every((c) => c.evidence.source === "mock-market")).toBe(true);
  });
});
