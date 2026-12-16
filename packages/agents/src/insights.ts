import type { Listing, Requirements } from "@estateswarm/contracts";
import { FOCUS, type Comparable, type Focus, type SpecialistProvider } from "@estateswarm/tools";
import type { ResearchTask } from "./supervisor.js";
import { medianPricePerSqft, type RankedListing } from "./ranking.js";

export interface Insight {
  focus: Focus;
  mode: "rules" | "model" | "fallback";
}

// A slow analyst must never turn a successful source lookup into a failed one.
export async function analyzeSource(
  provider: SpecialistProvider | undefined,
  source: ResearchTask,
  question: string,
  requirements: Requirements,
  rows: (Listing | Comparable)[],
  timeoutMs: number,
): Promise<Insight | undefined> {
  if (!rows.length || requirements.intent === "SELL") return;
  const defaults = {
    inventory: requirements.maxBudgetFils !== undefined && !/space|larger|bigger|small|sqft/i.test(question) ? "budget" : "space",
    geo: "distance",
    market: rows.length > 1 ? "unitPrice" : "sample",
  } as const;
  const focus = defaults[source];
  if (!provider) return { focus, mode: "rules" };
  if (timeoutMs < 1) return { focus, mode: "fallback" };
  let timer: NodeJS.Timeout | undefined;
  try {
    const selected = await Promise.race([
      provider({
        source, question, intent: requirements.intent, purpose: requirements.purpose,
        maxBudgetAed: requirements.maxBudgetFils === undefined ? undefined : requirements.maxBudgetFils / 100,
        radiusKm: requirements.radiusMeters === undefined ? undefined : requirements.radiusMeters / 1000,
        observations: rows.slice(0, 50).map((row) => ({
          priceAed: row.priceFils / 100, bedrooms: row.bedrooms, areaSqft: row.areaSqft,
          distanceKm: "distanceMeters" in row && row.distanceMeters !== undefined ? row.distanceMeters / 1000 : undefined,
        })),
      }),
      new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), timeoutMs); }),
    ]);
    if (selected && FOCUS[source].some((key) => key === selected)) return { focus: selected, mode: "model" };
  } catch {
    // Provider failures and quota exhaustion leave the original evidence intact.
  } finally {
    clearTimeout(timer);
  }
  return { focus, mode: "fallback" };
}

const aed = (fils: number) => "AED " + Math.round(fils / 100).toLocaleString("en-US");

// Render facts only about the final top pick. External comparables are never candidates.
export function salesHighlights(
  first: RankedListing | undefined,
  r: Requirements,
  insights: Partial<Record<ResearchTask, Insight | undefined>>,
  comps: Comparable[],
): string[] {
  if (!first) return [];
  const l = first.listing;
  const reasons: string[] = [];
  if (insights.inventory?.focus === "budget" && r.maxBudgetFils !== undefined) {
    const gap = r.maxBudgetFils - l.priceFils;
    reasons.push(gap > 0 ? `${aed(gap)} below your price limit` : "at your price limit");
  } else if (l.areaSqft) {
    reasons.push(`${l.areaSqft.toLocaleString("en-US")} sq ft`);
  }
  if (l.distanceMeters !== undefined && insights.geo) {
    const distance = (l.distanceMeters / 1000).toFixed(1);
    reasons.push(insights.geo.focus === "radius" && r.radiusMeters
      ? `${distance} km from the centre of the ${r.radiusMeters / 1000} km search radius (straight-line)`
      : `${distance} km straight-line from ${r.location}`);
  }
  const lines = [`I'd start with ${l.title}${reasons.length ? " — " + reasons.join(", ") : ""}.`];
  if (l.sourceRef?.startsWith("prov:")) {
    const peers = comps.filter((c) => c.externalId !== l.id && c.communityName === l.communityName &&
      c.description === l.propertyType && c.bedrooms === l.bedrooms);
    const median = medianPricePerSqft(peers);
    if (median && peers.length >= 3 && l.areaSqft && r.intent === "BUY")
      lines.push(`The asking price is ${aed(l.priceFils/l.areaSqft)} per sq ft. The median for ${peers.length} other PROV listings with the same property type and bedroom count in ${l.communityName} is ${aed(median)} per sq ft. These are asking prices only.`);
    return lines;
  }
  const median = medianPricePerSqft(comps);
  if (insights.market && median && l.areaSqft && r.intent === "BUY") {
    const count = comps.filter((c) => c.areaSqft > 0 && c.priceFils > 0).length;
    lines.push(insights.market.focus === "unitPrice" && count > 1
      ? `It costs about ${aed(l.priceFils / l.areaSqft)} per sq ft. The median across ${count} fictional comparables is ${aed(median)} per sq ft.`
      : `A sample of ${count} fictional comparable${count === 1 ? "" : "s"} matched. Ask a broker to check recent sales in the building before deciding.`);
  }
  return lines;
}
