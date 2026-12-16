import type { Evidence, Listing, Requirements } from "@estateswarm/contracts";
import {
  PROV_TENANT,
  findCommunity,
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
  searchCommunity(tenantId: string, filters: Omit<ListingSearchFilters, "lon" | "lat"> & { communityName: string }): Promise<Listing[]>;
  findCommunity(tenantId: string, name: string): Promise<{ id: string; name: string; lon: number; lat: number } | null>;
}

export function createInventorySource(pool: Pool): InventorySource {
  return {
    searchNearby: (tenantId, f) => withTenant(pool, tenantId, (db) => searchListings(db, tenantId, f)),
    findCommunity: (tenantId, name) => withTenant(pool, tenantId, (db) => findCommunity(db, tenantId, name)),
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

// A community the brokerage already knows wins over the maps provider: it is their own data,
// and geocoders resolve vague names like "Dubai Hills" to the wrong place.
export async function resolveLocation(deps: ResearchDeps, tenantId: string, text: string): Promise<ResolvedLocation> {
  const community = await deps.inventory.findCommunity(tenantId, text).catch(() => null);
  if (community) {
    return { name: community.name, lon: community.lon, lat: community.lat, evidence: { source: "internal-communities", sourceId: community.id, observedAt: new Date().toISOString() } };
  }
  const location = await deps.maps.resolve(text);
  if (!location) throw new AgentError("LOCATION_UNRESOLVED");
  return location;
}

// Inventory agent: listings in the community the buyer named (no maps needed).
export async function inventoryAgent(deps: ResearchDeps, tenantId: string, r: Requirements) {
  if (tenantId === PROV_TENANT) return namedAreaAgent(deps, tenantId, r, "community");
  const listings = await deps.inventory.searchCommunity(tenantId, { ...filtersFor(r), communityName: r.location, radiusMeters: radiusOf(r) });
  return { data: listings, evidence: listings.flatMap(listingEvidence) };
}

// Approved PROV records have named areas but no coordinates. Never invent a
// centre or silently satisfy a hard distance constraint with a name match.
export async function namedAreaAgent(deps: ResearchDeps, tenantId: string, r: Requirements, areaScope: "community"|"district"|"all") {
  const listings = r.radiusMeters && !r.radiusAssumed ? [] : await deps.inventory.searchCommunity(tenantId, {
    ...filtersFor(r), areaScope, propertyType:r.propertyType, communityName:r.location, radiusMeters:0,
    limit: 2147483647, // score the entire filtered pool before truncating for presentation
  });
  return { data:listings, evidence:listings.flatMap(listingEvidence) };
}

export async function provAskingPrices(deps: ResearchDeps, tenantId: string, r: Requirements) {
  const peers = await namedAreaAgent(deps, tenantId, {...r, minBudgetFils:undefined, maxBudgetFils:undefined}, "all");
  const data: Comparable[] = peers.data.flatMap((l) => !l.areaSqft || l.bedrooms === null || !l.verifiedAt ? [] : [{
    description: l.propertyType, externalId:l.id, priceFils:l.priceFils, bedrooms:l.bedrooms, areaSqft:l.areaSqft,
    communityName:l.communityName, evidence:{source:"prov-asking",sourceId:l.id,observedAt:l.verifiedAt},
  }]);
  return {data, evidence:data.map((c) => c.evidence)};
}

// Geospatial agent: resolve the place, then search within the radius with PostGIS.
export async function geoAgent(deps: ResearchDeps, tenantId: string, r: Requirements, target = resolveLocation(deps, tenantId, r.location)) {
  const location = await target;
  const listings = await deps.inventory.searchNearby(tenantId, {
    ...filtersFor(r),
    lon: location.lon,
    lat: location.lat,
    radiusMeters: radiusOf(r),
  });
  return { data: { location, listings }, evidence: [location.evidence, ...listings.flatMap(listingEvidence)] };
}

// Market research agent: external comparables around the place, for price context only.
export async function marketAgent(deps: ResearchDeps, tenantId: string, r: Requirements, target = resolveLocation(deps, tenantId, r.location)): Promise<{ data: Comparable[]; evidence: Evidence[] }> {
  const location = await target;
  const comparables = await deps.market.searchComparables({
    purpose: r.intent === "RENT" ? "RENT" : "SALE",
    lon: location.lon,
    lat: location.lat,
    radiusMeters: radiusOf(r),
    minPriceFils: r.minBudgetFils,
    maxPriceFils: r.maxBudgetFils,
  });
  return { data: comparables, evidence: comparables.map((c) => c.evidence) };
}
