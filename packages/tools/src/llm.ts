import type {
  RequirementsDraft,
  RequirementsPatch,
  RunOutcome,
} from "@estateswarm/contracts";

export interface ShortlistFact {
  id: string;
  title: string;
  priceFils: number;
  bedrooms: number | null;
  distanceMeters?: number | undefined;
  areaSqft?: number | null | undefined;
}

// Everything the consultant may say, decided by code. The LLM only turns it into words.
export interface ResponseFacts {
  outcome: RunOutcome;
  communityOnly?: boolean;
  requirements: RequirementsDraft;
  shortlist: ShortlistFact[];
  unavailableSources: string[]; // e.g. ["market comparables"]; must be disclosed
  highlights?: string[]; // grounded reasons to consider the first ranked option
  nextStep?: string;
  questions: string[]; // at most two qualification questions
  intro?: string[]; // paragraphs written by code (mortgage steps, objection framing); said before anything else
  objection?: "PRICE" | "DISTANCE" | "SIZE";
  persona?: { name: string; role: string; voice: string }; // how to sound; never changes the facts
}

export interface ConsultantReply {
  text: string;
  citedListingIds: string[]; // checked by the caller: must all be in the shortlist
}

export interface LlmProvider {
  // Structured extraction from untrusted buyer text. Fields not mentioned stay undefined.
  extract(text: string): Promise<RequirementsPatch>;
  respond(facts: ResponseFacts): Promise<ConsultantReply>;
}

// ---- Mock implementation: deterministic, offline, no model calls ----

// "1.5m" -> 1_500_000, "900k" -> 900_000, "1,250,000" -> 1_250_000
function toAed(value: string, unit: string | undefined): number {
  const n = Number(value.replace(/,/g, ""));
  const u = unit?.toLowerCase();
  if (u === "m" || u === "million") return n * 1_000_000;
  if (u === "k") return n * 1_000;
  return n;
}
const NUM = String.raw`(\d[\d,]*(?:\.\d+)?)`;
const UNIT = String.raw`\s*(m|million|k)?\b`;
const fils = (aed: number) => Math.round(aed * 100);

import { spokenNumbers } from "./spoken.js";

export function mockExtract(text: string): RequirementsPatch {
  const t = spokenNumbers(text); // bound the work on untrusted input
  const patch: RequirementsPatch = {};

  // Expected income on a purchase must not silently switch the search to rentals.
  const expectedRent = /\b(?:in|as) rent\b|\brent\s+(?:of|about|income)\b|\brent\s+(?:aed\s*)?\d[\d,.]*k?\s*(?:aed\s*)?(?:a|per|\/)\s*(?:year|month)\b/i.test(t);
  if (/\b(rent|renting|lease)\b/i.test(t) && !expectedRent) patch.intent = "RENT";
  else if (/\b(sell|selling)\b/i.test(t)) patch.intent = "SELL";
  else if (/\b(buy|buying|purchase)\b/i.test(t)) patch.intent = "BUY";

  const place = t.match(
    /(?<!\bpay\s)(?<!\bpaying\s)\b(?:near|in|around)\s+([A-Za-z][A-Za-z ]{1,40}?)(?=\s+(?:for|under|up to|below|with|between|within|budget|and|at|using|on a|as an)\b|[,.!?]|$)/i,
  );
  if (place?.[1] && !/^(?:rent|cash|mortgage|rental income)$/i.test(place[1].trim())) patch.location = place[1].trim();
  // A short answer to "which area?" often has no preposition.
  const area = t.match(/^(dubai hills(?: estate)?|dubai marina|downtown dubai|jumeirah village circle|jvc)(?:[,.!?]|$)/i);
  if (area) patch.location = area[1];

  // "AED 1–2 million" (both numbers take the unit of the second when the first has none)
  const range = t.match(
    new RegExp(`${NUM}${UNIT}\\s*(?:-|–|to)\\s*${NUM}${UNIT}`, "i"),
  );
  if (range?.[1] && range[3]) {
    patch.minBudgetFils = fils(toAed(range[1], range[2] ?? range[4]));
    patch.maxBudgetFils = fils(toAed(range[3], range[4]));
  } else {
    const max = t.match(
      new RegExp(
        `(?:max(?:imum)?(?:\\s+budget)?(?:\\s+to)?|under|up\\s+to|below|budget\\s+(?:of|is))\\s*(?:aed\\s*)?${NUM}${UNIT}`,
        "i",
      ),
    );
    if (max?.[1]) patch.maxBudgetFils = fils(toAed(max[1], max[2]));
  }

  const km = t.match(/\bwithin\s+(\d+(?:\.\d+)?)\s*km\b/i);
  if (km?.[1]) patch.radiusMeters = Math.round(Number(km[1]) * 1000);

  const kind = t.match(/\b(hotel apartment|apartment|flat|townhouse|villa|penthouse|duplex|office(?: space)?|shop|warehouse|retail|commercial|land)s?\b/i)?.[1]?.toUpperCase();
  if (kind && !(kind === "LAND" && /Dubai Land/i.test(t))) patch.propertyType = kind === "FLAT" ? "APARTMENT" : kind === "OFFICE" ? "OFFICE SPACE" : kind;
  if (/\bstudio\b/i.test(t)) patch.bedrooms = 0;
  const beds = t.match(/\b(\d{1,2})\s*(?:br|bed|beds|bedroom|bedrooms)\b/i);
  if (beds?.[1]) patch.bedrooms = Number(beds[1]);

  if (/\b(invest|investment|rental yield)\b/i.test(t))
    patch.purpose = "INVESTMENT";
  else if (/\b(live in|to live|family home|for my family)\b/i.test(t))
    patch.purpose = "RESIDENCE";

  if (/\bcash\b/i.test(t)) patch.paymentMethod = "CASH";
  else if (/\bmortgage\b/i.test(t)) patch.paymentMethod = "MORTGAGE";

  return patch;
}

const aed = (f: number) => `AED ${(f / 100).toLocaleString("en-US")}`;

// Turns facts into text. Used by the mock, and as the safe fallback when a real LLM's reply fails checks.
export function templateResponse(facts: ResponseFacts): ConsultantReply {
  const r = facts.requirements;
  const lines: string[] = [];
  const cited: string[] = [];
  lines.push(...(facts.intro ?? []));

  if (facts.outcome === "NEED_DETAILS") {
    const missing = [
      r.intent ? "" : "whether you want to buy or rent",
      r.location ? "" : "which area you are interested in",
    ].filter(Boolean);
    lines.push(
      `Happy to help. Could you tell me ${missing.join(" and ")}? A budget range helps too.`,
    );
  } else if (facts.outcome === "ANSWERED") {
    // The intro above is the whole answer.
  } else if (facts.outcome === "NOT_SUPPORTED") {
    lines.push("I can help with buying or renting here. For a sale, please speak with a broker.");
  } else if (facts.outcome === "SEARCH_FAILED") {
    lines.push(
      "Sorry, I could not search our listings just now. This is a technical problem, not a lack of properties. Please try again shortly.",
    );
  } else {
    const budget =
      r.minBudgetFils !== undefined && r.maxBudgetFils !== undefined
        ? ` within ${aed(r.minBudgetFils)}–${aed(r.maxBudgetFils)}`
        : r.maxBudgetFils !== undefined
          ? ` up to ${aed(r.maxBudgetFils)}`
          : "";
    const radius =
      !facts.communityOnly && r.radiusMeters !== undefined ? `${r.radiusMeters / 1000} km` : "";
    const assumed = !facts.communityOnly && r.radiusAssumed
      ? ` (I assumed a ${radius} radius; tell me if you prefer another)`
      : "";

    if (facts.outcome === "NO_MATCHES") {
      lines.push(
        `I found no available listings near ${r.location}${budget}${radius ? ` within ${radius}` : ""}.`,
      );
      lines.push("Would you like me to widen the area or adjust the budget?");
    } else {
      if (facts.highlights?.length) lines.push(...facts.highlights);
      lines.push(
        `Here ${facts.shortlist.length === 1 ? "is 1 option" : `are ${facts.shortlist.length} options`} near ${r.location}${budget}${assumed}:`,
      );
      facts.shortlist.forEach((l, i) => {
        const beds =
          l.bedrooms === null
            ? ""
            : l.bedrooms === 0
              ? ", studio"
              : `, ${l.bedrooms} bedroom${l.bedrooms > 1 ? "s" : ""}`;
        const dist =
          l.distanceMeters !== undefined
            ? `, ${(l.distanceMeters / 1000).toFixed(1)} km straight-line from ${r.location}`
            : "";
        const area = facts.objection === "SIZE" && l.areaSqft ? `, ${l.areaSqft.toLocaleString("en-US")} sqft` : "";
        lines.push(`${i + 1}. ${l.title}: ${aed(l.priceFils)}${beds}${area}${dist}.`);
        cited.push(l.id);
      });
    }
  }

  if (facts.unavailableSources.length > 0) {
    lines.push(
      `Note: ${facts.unavailableSources.join(" and ")} ${facts.unavailableSources.length > 1 ? "were" : "was"} unavailable, so this answer is based on partial data.`,
    );
  }
  if (facts.shortlist.length || facts.outcome === "NO_MATCHES") {
    lines.push(facts.communityOnly ? "PROV asking prices. Confirm availability with the broker." : "Demo data: these listings are fictional.");
  }
  if (facts.outcome === "SHORTLIST") {
    lines.push(facts.nextStep ?? "If the first option looks promising, select Request viewing on its card to ask a broker for times.");
    if (facts.questions[0]) lines.push(facts.questions[0]);
  }
  return { text: lines.join("\n"), citedListingIds: cited };
}

export const mockLlmProvider: LlmProvider = {
  async extract(text) {
    return mockExtract(text);
  },
  async respond(facts) {
    return templateResponse(facts);
  },
};
