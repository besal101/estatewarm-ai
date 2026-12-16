import type { Evidence, Listing, Requirements } from "@estateswarm/contracts";
import { haversineMeters, type Comparable, type ResolvedLocation } from "@estateswarm/tools";
import { listingEvidence } from "./research.js";

// Deterministic ranking (docs/architecture.md "Ranking"). No LLM involved.
// 1. Merge and deduplicate candidates from all sources.
// 2. Hard filters: anything failing them is never shown.
// 3. Score soft components 0..1. A component without evidence is LEFT OUT, not guessed, and the
//    remaining weights are renormalized. `coverage` says how much of the weight had evidence.

export const WEIGHTS = { budget: 0.3, proximity: 0.3, marketValue: 0.2, preferences: 0.15, freshness: 0.05 } as const;
export type Component = keyof typeof WEIGHTS;

export interface RankedListing {
  listing: Listing;
  score: number;
  coverage: number;
  components: Partial<Record<Component, number>>;
  evidence: Evidence[];
}

export interface RankInput {
  candidates: Listing[];
  requirements: Requirements;
  location?: ResolvedLocation | undefined; // from the geo agent, if it succeeded
  comparables?: Comparable[] | undefined; // from the market agent, if it succeeded
  now: Date;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

export function rankListings(input: RankInput): RankedListing[] {
  const { requirements: r, location } = input;

  // Deduplicate by id; prefer the copy that already knows its distance.
  const byId = new Map<string, Listing>();
  for (const l of input.candidates) {
    const seen = byId.get(l.id);
    if (!seen || (seen.distanceMeters === undefined && l.distanceMeters !== undefined)) byId.set(l.id, l);
  }

  const medianPpsf = r.intent === "BUY" ? medianPricePerSqft(input.comparables ?? []) : undefined;

  return [...byId.values()]
    .map((l) =>
      l.distanceMeters === undefined && location && l.lat !== null && l.lon !== null ? { ...l, distanceMeters: Math.round(haversineMeters(location, {lat:l.lat, lon:l.lon})) } : l,
    )
    .filter((l) => passesHardFilters(l, r))
    .map((l) => score(l, r, medianPpsf, input))
    .sort((a, b) => b.score - a.score || a.listing.id.localeCompare(b.listing.id)); // stable tie-break by id
}

function passesHardFilters(l: Listing, r: Requirements): boolean {
  const purpose = r.intent === "RENT" ? "RENT" : "SALE";
  return (
    l.status === "AVAILABLE" &&
    l.verifiedAt !== null &&
    l.purpose === purpose &&
    (r.minBudgetFils === undefined || l.priceFils >= r.minBudgetFils) &&
    (r.maxBudgetFils === undefined || l.priceFils <= r.maxBudgetFils) && // no automatic budget expansion
    (r.bedrooms === undefined || l.bedrooms === r.bedrooms) &&
    (l.distanceMeters === undefined || r.radiusMeters === undefined || l.distanceMeters <= r.radiusMeters)
  );
}

function score(l: Listing, r: Requirements, medianPpsf: number | undefined, input: RankInput): RankedListing {
  const c: Partial<Record<Component, number>> = {};
  const evidence = listingEvidence(l);

  // Budget: inside the range is required; cheaper within it scores a little higher.
  if (r.minBudgetFils !== undefined && r.maxBudgetFils !== undefined) {
    const span = r.maxBudgetFils - r.minBudgetFils;
    c.budget = span === 0 ? 1 : 1 - (0.5 * (l.priceFils - r.minBudgetFils)) / span;
  } else if (r.maxBudgetFils !== undefined) {
    c.budget = 1 - (0.5 * l.priceFils) / r.maxBudgetFils;
  }

  if (l.distanceMeters !== undefined && r.radiusMeters !== undefined && input.location) {
    c.proximity = clamp01(1 - l.distanceMeters / r.radiusMeters);
    evidence.push(input.location.evidence);
  }

  // Market value: price per sqft vs. the median of comparables. Below median scores higher.
  if (medianPpsf !== undefined && l.areaSqft) {
    c.marketValue = clamp01(0.5 + (medianPpsf - l.priceFils / l.areaSqft) / medianPpsf);
    evidence.push(...(input.comparables ?? []).map((cmp) => cmp.evidence));
  }

  if (r.propertyType !== undefined) c.preferences = l.propertyType === r.propertyType ? 1 : 0;

  // Freshness: verified in the last 7 days = 1, fading to 0 at 90 days.
  if (l.verifiedAt) {
    const ageDays = (input.now.getTime() - new Date(l.verifiedAt).getTime()) / 86_400_000;
    c.freshness = clamp01(1 - (ageDays - 7) / 83);
  }

  let coverage = 0;
  let weighted = 0;
  for (const [name, value] of Object.entries(c) as [Component, number][]) {
    coverage += WEIGHTS[name];
    weighted += WEIGHTS[name] * value;
  }
  const components = Object.fromEntries(Object.entries(c).map(([k, v]) => [k, round4(v)]));
  return { listing: l, score: coverage > 0 ? round4(weighted / coverage) : 0, coverage: round4(coverage), components, evidence };
}

export function medianPricePerSqft(comparables: Comparable[]): number | undefined {
  const values = comparables.filter((c) => c.areaSqft > 0 && c.priceFils > 0).map((c) => c.priceFils / c.areaSqft);
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}
