import type { Evidence } from "@estateswarm/contracts";
import { haversineMeters, type Point } from "./geo.js";

// A recent sale or listing from an EXTERNAL source, used only for price comparison.
// Never shown to a buyer as something they can buy: that is internal inventory only.
export interface Comparable extends Partial<Point> {
  communityName?: string;
  externalId: string;
  description: string;
  priceFils: number;
  bedrooms: number;
  areaSqft: number;
  evidence: Evidence;
}

export interface ComparableFilters extends Point {
  purpose?: "RENT" | "SALE";
  radiusMeters: number;
  minPriceFils?: number | undefined;
  maxPriceFils?: number | undefined;
}

// Every market data provider implements this. Real providers need an authorized data agreement first.
export interface MarketProvider {
  searchComparables(filters: ComparableFilters): Promise<Comparable[]>;
}

const OBSERVED = "2026-01-01T00:00:00.000Z";
const AED = 100;

// FICTIONAL comparables.
const COMPARABLES = [
  { externalId: "mock-c1", description: "1BR apartment, Dubai Hills", aed: 1_200_000, bedrooms: 1, areaSqft: 760, lon: 55.2450, lat: 25.1030 },
  { externalId: "mock-c2", description: "2BR apartment, Dubai Hills", aed: 1_850_000, bedrooms: 2, areaSqft: 1120, lon: 55.2400, lat: 25.1100 },
  { externalId: "mock-c3", description: "3BR townhouse, Dubai Hills", aed: 2_750_000, bedrooms: 3, areaSqft: 2050, lon: 55.2480, lat: 25.0950 },
  { externalId: "mock-c4", description: "1BR apartment, Dubai Marina", aed: 1_400_000, bedrooms: 1, areaSqft: 820, lon: 55.1403, lat: 25.0805 },
];

export const mockMarketProvider: MarketProvider = {
  async searchComparables(f) {
    if (f.purpose === "RENT") return []; // The demo feed contains sale prices only.
    return COMPARABLES.filter(
      (c) =>
        haversineMeters(f, c) <= f.radiusMeters &&
        (f.minPriceFils === undefined || c.aed * AED >= f.minPriceFils) &&
        (f.maxPriceFils === undefined || c.aed * AED <= f.maxPriceFils),
    ).map(({ aed, ...c }) => ({
      ...c,
      priceFils: aed * AED,
      evidence: { source: "mock-market", sourceId: c.externalId, observedAt: OBSERVED },
    }));
  },
};
