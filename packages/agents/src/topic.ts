import { spokenNumbers, type WebAnswer } from "@estateswarm/tools";
import { grossYield, mortgageEstimate } from "./finance.js";
import type { RankedListing } from "./ranking.js";

// What the buyer's message is about. Rules, not a model: cheap, testable, and the answers below are
// written by code (docs/security.md: financial figures come from code, no investment or legal advice).
// shortcut: keyword rules miss unusual phrasing (it then falls back to a normal search); add an LLM classifier if that hurts.
export type Topic = "SEARCH" | "MORTGAGE" | "MARKET_OPINION" | "LISTING_QUESTION" | "OBJECTION_PRICE" | "OBJECTION_DISTANCE" | "OBJECTION_SIZE";

// A question word at the start of a sentence, or a question mark. "I will pay by mortgage" is not a question.
const ASKS = /\?|(?:^|[.!]\s*)(?:what|how|can|could|do|does|is|are|which|explain|tell me)\b/i;

export function classifyTopic(text: string): Topic {
  const t = spokenNumbers(text);
  if (/\bmarket\b.*\b(good|bad|safe|risky|crash|bubble|going up|go up|worth)\b|\b(good|right|best) time to (buy|invest)\b|\bgood (for )?investment\b|\bwill prices\b|\b(good|great|high|decent|guaranteed|expected) (returns?|roi|yield)\b|\b(returns?|roi|yield|rental income|appreciat\w*|capital gains?) (on|from|of)\b|\bget (a )?(good )?returns?\b|\bworth investing\b|\bprofit(able)?\b/i.test(t)) return "MARKET_OPINION";
  if (/\b(mortgage|home loan|loan|financing|interest rate|down ?payment|monthly payment|installments?)\b/i.test(t) && ASKS.test(t)) return "MORTGAGE";
  // "Do you think the 1,050,000 studio is a good fit?": a question about what was already shown, not a new search.
  if (ASKS.test(t) && /\b(good|right|great|best|decent|suitable|worth)\b.{0,20}\b(fit|deal|buy|option|choice|one|for me)\b|\bworth (it|buying)\b|\bsuit(s|able)? (me|us)\b/i.test(t) && !/\binvest|return|roi|yield|market/i.test(t)) return "LISTING_QUESTION";
  if (/\btoo (expensive|pricey|high|much)\b|\b(over|above|beyond|out of) (my )?budget\b|\bcan'?t afford\b|\bcheaper\b|\bmore affordable\b/i.test(t)) return "OBJECTION_PRICE";
  if (/\btoo far\b|\bcloser\b|\bnearer\b/i.test(t)) return "OBJECTION_DISTANCE";
  if (/\btoo (small|tiny|cramped)\b|\bbigger\b|\blarger\b|\bmore space\b/i.test(t)) return "OBJECTION_SIZE";
  return "SEARCH";
}

export interface FinanceHints {
  annualRatePct?: number;
  termYears?: number;
  downPaymentPct?: number;
  annualRentFils?: number; // yearly rent the buyer expects; only set when they gave an amount AND a period
}

// "5% over 25 years, 30% down" -> { annualRatePct: 5, termYears: 25, downPaymentPct: 30 }. Only what the buyer said.
export function parseFinanceHints(text: string): FinanceHints {
  const t = spokenNumbers(text);
  const hints: FinanceHints = {};
  const down = t.match(/(\d+(?:\.\d+)?)\s*%\s*(?:down|deposit)|down ?payment\s*(?:of|is)?\s*(\d+(?:\.\d+)?)\s*%/i);
  if (down) hints.downPaymentPct = Number(down[1] ?? down[2]);
  const rest = down ? t.replace(down[0], " ") : t;
  const rate = rest.replace(/\b(?:yield|roi|return)\s*(?:of|is|at)?\s*\d+(?:\.\d+)?\s*%|\d+(?:\.\d+)?\s*%\s*(?:yield|roi|return|deposit|fee)/gi, " ").match(/(?<![-\d.])(\d+(?:\.\d+)?)\s*%/);
  if (rate) hints.annualRatePct = Number(rate[1]);
  const years = t.match(/(?<![-\d])(\d{1,2})[\s-]*(?:years?|yrs?)\b/i);
  if (years) hints.termYears = Number(years[1]);
  const rent = parseRent(t);
  if (rent !== undefined) hints.annualRentFils = rent;
  return hints;
}

// "rent of AED 90,000 a year", "expect 7.5k per month in rent" -> yearly rent in fils. No period, no number: undefined (we ask).
function parseRent(t: string): number | undefined {
  const num = String.raw`(\d[\d,]*(?:\.\d+)?)\s*(k)?\s*(?:aed|dirhams?)?`;
  const per = String.raw`\s*(?:a|per|\/|each|every)\s*(month|mo|year|yr)\b`;
  const m = t.match(new RegExp(String.raw`\brent\w*[^\d.]{0,30}` + num + per, "i")) ?? t.match(new RegExp(num + per + String.raw`\s*(?:in |as )?(?:rent|rental)`, "i"));
  if (!m) return undefined;
  const amount = Number(m[1]!.replace(/,/g, "")) * (m[2] ? 1000 : 1);
  const yearly = /^(year|yr)$/i.test(m[3]!) ? amount : amount * 12;
  return Number.isFinite(yearly) && yearly > 0 && yearly < 1e9 ? Math.round(yearly * 100) : undefined;
}

// Objection handling: reorder what the buyer already qualifies for. The hard filters (budget, radius,
// availability) are unchanged, so an objection never widens the budget on its own.
export function reorderForObjection(ranked: RankedListing[], topic: Topic): RankedListing[] {
  const by = (key: (l: RankedListing["listing"]) => number) => (a: RankedListing, b: RankedListing) =>
    key(a.listing) - key(b.listing) || a.listing.id.localeCompare(b.listing.id);
  if (topic === "OBJECTION_PRICE") return [...ranked].sort(by((l) => l.priceFils));
  if (topic === "OBJECTION_DISTANCE") return [...ranked].sort(by((l) => l.distanceMeters ?? Infinity));
  if (topic === "OBJECTION_SIZE") return [...ranked].sort(by((l) => -(l.areaSqft ?? 0)));
  return ranked;
}

export interface NoteListing {
  title: string;
  priceFils: number;
  bedrooms?: number | null | undefined;
  areaSqft?: number | null | undefined;
  distanceMeters?: number | undefined;
}

const aed = (fils: number) => `AED ${Math.round(fils / 100).toLocaleString("en-US")}`;

const MORTGAGE_STEPS = [
  "In general, buying with a mortgage goes like this (lenders differ, so your bank or a broker must confirm the details):",
  "1. Work out what you can afford and ask a lender for pre-approval.",
  "2. Choose a property and agree the purchase terms.",
  "3. The lender values the property and issues a formal offer.",
  "4. You pay the down payment and fees, and the transfer is registered.",
  "I can't tell you whether you would be approved or what rate you would get.",
];

// Paragraphs the consultant says before (or instead of) the listings. All written here, in code.
export function topicNotes(topic: Topic, hints: FinanceHints, listings: NoteListing[], web?: WebAnswer): string[] {
  switch (topic) {
    case "MARKET_OPINION":
      if (web) return webNotes(web, hints, listings);
      return [...yieldNotes(hints, listings), "I can't call the market or promise a return, and anyone who does is guessing. What decides it is the price you pay, the rent you actually get, service charges, empty months and fees, plus whatever the market does later. A broker can sanity-check those numbers for you."];
    case "LISTING_QUESTION":
      return listings.length === 0
        ? ["I haven't shown you anything yet, so I have nothing to compare. Tell me where and your budget and I'll find some options."]
        : [
            "Here's how the options I showed you stack up, so you can judge the fit:",
            ...listings.slice(0, 3).map((l) => {
              const beds = l.bedrooms === undefined || l.bedrooms === null ? "" : l.bedrooms === 0 ? ", studio" : `, ${l.bedrooms} bedroom${l.bedrooms > 1 ? "s" : ""}`;
              const dist = l.distanceMeters === undefined ? "" : `, ${(l.distanceMeters / 1000).toFixed(1)} km from your area`;
              return `- ${l.title}: ${aed(l.priceFils)}${beds}${dist}`;
            }),
            "Whether one is right for you depends on what matters most: space, location or price. Tell me which and I'll say which fits best.",
          ];
    case "OBJECTION_PRICE":
      return ["Understood, price matters. I can't change what a seller asks, and I won't stretch your budget on my own. These are the lowest-priced options within your current budget:"];
    case "OBJECTION_DISTANCE":
      return ["Understood. These are the options closest to the area you asked for:"];
    case "OBJECTION_SIZE":
      return ["Understood. These are the largest options (by area) within your current budget:"];
    case "MORTGAGE":
      return [...MORTGAGE_STEPS, ...mortgageEstimates(hints, listings)];
    default:
      return [];
  }
}

// What the web says, clearly labelled: it is not our view, not verified by us, and not advice.
function webNotes(web: WebAnswer, hints: FinanceHints, listings: NoteListing[]): string[] {
  const host = (url: string) => new URL(url).hostname.replace(/^www\./, "");
  return [
    "Nobody can promise where Dubai property goes next, but here's what I found on the web:",
    web.summary,
    "That's a summary of public web pages, not my opinion or financial advice, and I haven't verified it. Sources:",
    ...web.sources.map((s) => `- ${s.title} (${host(s.url)}): ${s.url}`),
    ...(hints.annualRentFils !== undefined ? yieldNotes(hints, listings) : ["If you tell me the rent you'd expect, like “rent of AED 90,000 a year”, I can work out the yield on any listing."]),
  ];
}

export function yieldNotes(hints: FinanceHints, listings: NoteListing[]): string[] {
  if (hints.annualRentFils === undefined) {
    return ["Good question, and the quickest way to test it is gross yield: yearly rent divided by price. I don't have trustworthy rent figures, so I won't guess. Tell me what rent you'd expect, like “rent of AED 90,000 a year”, and I'll work it out for each option."];
  }
  if (listings.length === 0) return [];
  const rows = listings.slice(0, 3).map((l) => ({ l, y: grossYield(l.priceFils, hints.annualRentFils!) }));
  return [
    `At ${aed(hints.annualRentFils)} a year in rent, the gross yield works out to:`,
    ...rows.map(({ l, y }) => `- ${l.title} (${aed(l.priceFils)}): ${y.grossYieldPct}% a year, about ${y.paybackYears} years of rent to equal the price.`),
    "That's before service charges, empty months, fees, maintenance and mortgage interest, so your real return will be lower. I can't confirm that rent is realistic, so ask a broker to check what similar units rent for.",
  ];
}

export function mortgageEstimates(hints: FinanceHints, listings: NoteListing[]): string[] {
  const ask = "To estimate monthly payments, tell me the interest rate your lender quoted and the term, for example “5% over 25 years”. You can also use the mortgage estimate on any listing card.";
  if (hints.annualRatePct === undefined || hints.termYears === undefined) return [ask];
  if (listings.length === 0) return ["Once I have shown you some options, I can estimate monthly payments for them."];
  try {
    const down = hints.downPaymentPct ?? 20;
    const results = listings.slice(0, 3).map((l) => ({
      l,
      e: mortgageEstimate({ priceFils: l.priceFils, downPaymentPct: down, annualRatePct: hints.annualRatePct!, termYears: hints.termYears! }),
    }));
    return [
      `Estimated monthly payments at ${hints.annualRatePct}% over ${hints.termYears} years with ${down}% down${hints.downPaymentPct === undefined ? " (my assumption, tell me if different)" : ""}:`,
      ...results.map(({ l, e }) => `- ${l.title} (${aed(l.priceFils)}): about ${aed(e.monthlyPaymentFils)} per month on a ${aed(e.loanFils)} loan, ${aed(e.upfrontFils)} upfront.`),
      ...results[0]!.e.assumptions,
      results[0]!.e.disclaimer,
    ];
  } catch {
    return [ask]; // numbers outside sensible ranges: ask again instead of computing nonsense
  }
}
