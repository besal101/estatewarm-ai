import type { Evidence, Listing, Requirements } from "@estateswarm/contracts";
import {
  searchListings,
  searchListingsInCommunity,
  withTenant,
  type ListingSearchFilters,
  type Pool,
} from "@estateswarm/db";
import type { Comparable, MapsProvider, MarketProvider, ResolvedLocation } from "@estateswarm/tools";
import { AgentError } from "./task.js";

// The three research agents. Each returns data plus the evidence behind it, or throws AgentError.

// Read-only access to the tenant's listings. An interface so tests can swap in a failing one.
export interface InventorySource {
  searchNearby(tenantId: string, filters: ListingSearchFilters): Promise<Listing[]>;
  searchCommunity(tenantId: string, filters: Omit<ListingSearchFilters, "lon" | "lat" | "radiusMeters"> & { communityName: string }): Promise<Listing[]>;
}

export function createInventorySource(pool: Pool): InventorySource {
  return {
    searchNearby: (tenantId, f) => withTenant(pool, tenantId, (db) => searchListings(db, tenantId, f)),
    searchCommunity: (tenantId, f) => withTenant(pool, tenantId, (db) => searchListingsInCommunity(db, tenantId, f)),
  };
}

export interface ResearchDeps {
  inventory: InventorySource;
  maps: MapsProvider;
  market: MarketProvider;
}

const filtersFor = (r: Requirements) => ({
  purpose: r.intent === "RENT" ? ("RENT" as const) : ("SALE" as const),
  minPriceFils: r.minBudgetFils,
  maxPriceFils: r.maxBudgetFils,
  bedrooms: r.bedrooms,
  limit: 50,
});

export const listingEvidence = (l: Listing): Evidence[] =>
  l.verifiedAt ? [{ source: "internal-inventory", sourceId: l.id, observedAt: l.verifiedAt }] : [];

// updateRequirements always sets a radius once a location is known; fail loudly if it did not.
function radiusOf(r: Requirements): number {
  if (r.radiusMeters === undefined) throw new AgentError("RADIUS_MISSING");
  return r.radiusMeters;
}

async function resolve(maps: MapsProvider, text: string): Promise<ResolvedLocation> {
  const location = await maps.resolve(text);
  if (!location) throw new AgentError("LOCATION_UNRESOLVED");
  return location;
}

// Inventory agent: listings in the community the buyer named (no maps needed).
export async function inventoryAgent(deps: ResearchDeps, tenantId: string, r: Requirements) {
  const listings = await deps.inventory.searchCommunity(tenantId, { ...filtersFor(r), communityName: r.location });
  return { data: listings, evidence: listings.flatMap(listingEvidence) };
}

// Geospatial agent: resolve the place, then search within the radius with PostGIS.
export async function geoAgent(deps: ResearchDeps, tenantId: string, r: Requirements) {
  const location = await resolve(deps.maps, r.location);
  const listings = await deps.inventory.searchNearby(tenantId, {
    ...filtersFor(r),
    lon: location.lon,
    lat: location.lat,
    radiusMeters: radiusOf(r),
  });
  return { data: { location, listings }, evidence: [location.evidence, ...listings.flatMap(listingEvidence)] };
}

// Market research agent: external comparables around the place, for price context only.
export async function marketAgent(deps: ResearchDeps, r: Requirements): Promise<{ data: Comparable[]; evidence: Evidence[] }> {
  const location = await resolve(deps.maps, r.location);
  const comparables = await deps.market.searchComparables({
    lon: location.lon,
    lat: location.lat,
    radiusMeters: radiusOf(r),
    minPriceFils: r.minBudgetFils,
    maxPriceFils: r.maxBudgetFils,
  });
  return { data: comparables, evidence: comparables.map((c) => c.evidence) };
}
