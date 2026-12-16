import type { WorkflowStep as Step } from "@estateswarm/contracts";
import type { RequirementsDraft } from "./api";

export type Key = Step["agent"];
export type Stage = Partial<Record<Key, Step>>;
export const team = {
  requirements: ["Read brief", 0, "Extract criteria"],
  supervisor: ["Plan search", 1, "Assign sources"],
  inventory: ["Find listings", 2, "Check inventory"],
  geo: ["Check location", 3, "Check area"],
  market: ["Compare prices", 4, "Check market"],
  web: ["Search web", 8, "Find sources"],
  rank: ["Ranking", -1, "Rank matches"],
  sales: ["Plan follow-up", 9, "Choose next step"],
  finance: ["Check financing", 10, "Estimate payments"],
  investment: ["Estimate yield", 11, "Review rent"],
  consultant: ["Advise buyer", 5, "Prepare a reply"],
} as const;
export const order: Key[][] = [["requirements"], ["supervisor"], ["inventory", "geo", "market", "web"], ["rank"], ["sales", "finance", "investment"], ["consultant"]];
export function taskFor(key: Key, step?: Step) {
  const [task, face] = team[key];
  if (key === "consultant") {
    if (step?.summary.persona === "Nadia") return { task: "Analyze market", face: 6 };
    if (step?.summary.persona === "Rajan") return { task: "Assess investment", face: 7 };
  }
  return { task, face };
}

export const focusLabels = {
  budget: "Budget fit", space: "Floor area", distance: "Straight-line distance",
  radius: "Radius fit", unitPrice: "Price per sq ft", sample: "Sample size",
};

const focus = {
  budget: "Chose to highlight the difference between the asking price and your spending limit.",
  space: "Chose floor area to explain how much space the property offers.",
  radius: "Checked how the straight-line distance fits your search radius.",
  distance: "Chose straight-line distance from your target area. This does not estimate driving time.",
  unitPrice: "Selected price per square foot for comparison with the sample median. A single comparison is treated as limited evidence.",
  sample: "Flagged the size of the comparison sample. Recent sales should be verified with a broker.",
};
const outcomes = {
  SHORTLIST: "Shortlist prepared", NEED_DETAILS: "Asked for details", ANSWERED: "Question answered",
  NO_MATCHES: "No exact matches", SEARCH_FAILED: "Search unavailable", NOT_SUPPORTED: "Broker needed",
};
const num = (n: number, word: string, plural = word + "s") => `${n} ${n === 1 ? word : plural}`;

export function advice(s: Step["summary"]) {
  const aed = (n?: number) => "AED " + Math.round((n ?? 0) / 100).toLocaleString("en-US");
  if (s.communityOnly && s.action === "view") return ["Verify availability","Use the listing reference to check current availability with the broker. No request was sent."];
  switch (s.action) {
    case "view": return ["Offer a viewing", "Invite the buyer to request a viewing on the first match. A broker still needs to confirm availability."];
    case "compare": return ["Compare options", "Address the buyer’s concern by comparing the two leading matches and keeping the original filters."];
    case "qualify": return ["Clarify brief", "Confirm the target area and whether the buyer wants to buy or rent."];
    case "refine": return ["Review filters", "Ask which filter can change before broadening the search."];
    case "broker": return ["Broker referral", "Route selling enquiries to a broker. No external message was sent."];
    case "budget": return ["Ask for budget", "Confirm the maximum budget before narrowing down the shortlist."];
    case "retry": return ["Check availability", "Search sources were unavailable. Retry before discussing a viewing."];
    case "askLoan": return ["Check loan terms", "A purchase price, valid lender rate and loan term are needed. Confirm the down payment too."];
    case "askRent": return ["Check rent", "Confirm an asking price and expected monthly or yearly rent before calculating gross yield."];
    case "estimate": return [aed(s.monthlyFils) + "/mo", "First match · " + aed(s.monthlyFils) + " per month at " + s.annualRatePct + "% fixed for " + s.termYears + " years. " + aed(s.upfrontFils) + " upfront includes " + s.downPct + "% down" + (s.assumedDown ? " (assumed)" : "") + " and an assumed 4% transfer fee. Other fees excluded. Illustrative only. Confirm with a lender."];
    case "yield": return [s.grossYieldPct + "% gross yield", "First match · " + aed(s.annualRentFils) + " annual rent supplied by the buyer, divided by the asking price. Before vacancy, maintenance, service charges, financing and fees. Actual returns vary."];
    default: return ["No estimate", "No applicable calculation was requested for this search. Ask about a mortgage or provide an expected rent for a purchase."];
  }
}

export function describe(step: Step, r?: RequirementsDraft) {
  const s = step.summary;
  const n = s.found ?? s.comparables ?? s.sources ?? s.matched ?? 0;
  const why = s.insight ? " " + focus[s.insight.focus] : "";
  if (step.status === "FAILED") return ["Unavailable", "This source failed or timed out. The team can continue with the other available evidence."];
  switch (step.agent) {
    case "requirements": {
      const criteria = r && [r.intent, r.location, r.bedrooms === undefined ? "" : num(r.bedrooms, "bedroom"),
        r.maxBudgetFils === undefined ? "" : "up to AED " + (r.maxBudgetFils / 100).toLocaleString("en-US"),
        s.communityOnly ? "Named areas" : r.radiusMeters ? `${r.radiusMeters / 1000} km radius${r.radiusAssumed ? " (assumed)" : ""}` : ""].filter(Boolean).join(" · ");
      return [s.changed ? "Updated preferences" : "Kept preferences", criteria || (s.changed ? "Saved the updated search criteria for this request." : "No new criteria were saved. The team uses only the preferences you’ve provided.")];
    }
    case "supervisor": return [s.plan?.length ? num(s.plan.length,"agent") + " assigned" : "Direct reply",
      s.plan?.length ? "Planned to " + s.plan.map((k) => team[k][0].toLowerCase()).join(", ") + " in parallel." : "Passed the question to the consultant without a property search."];
    case "inventory": return s.communityOnly ? [num(n,"listing"),"Checked approved PROV listings in the named community against your criteria." + why] : [num(n, "listing") + " found", `Found ${num(n, "available property", "available properties")} in the requested community after applying your filters.` + why];
    case "geo": return s.communityOnly ? [num(n,"area match","area matches"), "Checked community, building and city names in PROV. Exact distances are unavailable."] : [n + " within " + (r?.radiusMeters ? r.radiusMeters / 1000 + " km" : "radius"), `Found ${num(n, "listing")} around the target location, including any that also appeared in inventory.` + why];
    case "market": return s.communityOnly ? [num(n,"asking price"),"Checked PROV asking prices. Comparisons use other listings with matching area, property type and bedroom count. Asking prices don’t affect ranking as independent valuations." + why] : [num(n, "comparable"), n ? `Found ${num(n, "fictional comparable")} for pricing context only.` + why : "No suitable demo comparisons were found. Ranking omitted market value."];
    case "web": return [num(n, "source"), "Retrieved a cited opinion summary. Web results are unverified and never affect ranking."];
    case "rank": return s.communityOnly ? [num(n,"match","matches") + " ranked","Filtered by area, purpose, property type, bedrooms and budget. Scored prices against your budget and used applicable preference and freshness evidence. No distance or external valuation was assumed."] : [num(n, "match", "matches") + " ranked", "Removed duplicates and applied hard filters. Budget and proximity each weigh 30%, market value 20%, property preference 15% and freshness 5%. Missing factors are excluded and weights rescaled."];
    case "sales":
    case "finance":
    case "investment": return advice(s);
    case "consultant": return s.communityOnly && s.outcome === "SHORTLIST" ? ["Shortlist prepared","Explained the first ranked PROV listing. The broker can confirm the price and availability using the reference on the card."] : [s.outcome ? outcomes[s.outcome] : "Reply prepared",
      s.outcome === "SHORTLIST" ? "Used the highest-ranked options to explain the top choice and invited you to request a viewing. No appointment was booked." :
      s.outcome === "ANSWERED" ? "Answered the question while keeping the same property cards." :
      s.outcome === "NO_MATCHES" ? "Kept your filters intact and asked whether to adjust them." :
      s.outcome === "NEED_DETAILS" ? "The search needs a location and buy or rent intent before all three property sources can run." : "Prepared an update about the limits of this search."];
  }
}
