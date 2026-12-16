import type { RequirementsDraft, WorkflowStep } from "@estateswarm/contracts";
import { grossYield, mortgageEstimate, MortgageInputSchema } from "./finance.js";
import { mortgageEstimates, topicNotes, yieldNotes, type FinanceHints, type NoteListing, type Topic } from "./topic.js";

export interface Brief {
  requirements: RequirementsDraft;
  topic: Topic;
  hints: FinanceHints;
  listings: NoteListing[];
  failed?: boolean;
}
export interface Advice {
  summary: Required<Pick<WorkflowStep["summary"], "action">> & WorkflowStep["summary"];
  notes: string[];
  nextStep?: string;
}
const skip = (): Advice => ({ summary: { action: "skip" }, notes: [] });

// No outbound actions. Only the buyer can request a viewing.
export function salesAgent({ requirements: r, topic, listings, failed }: Brief): Advice {
  const choose = (action: Advice["summary"]["action"], nextStep: string): Advice => ({ summary: { action }, notes: [], nextStep });
  if (r.intent === "SELL") return choose("broker", "Ask a broker about selling your property.");
  if (!r.intent || !r.location) return choose("qualify", "Confirm the area and whether you plan to buy or rent.");
  if (failed) return choose("retry", "Check availability again before suggesting a viewing.");
  if (!listings.length) return choose("refine", "Would a wider radius work for you?");
  if (topic.startsWith("OBJECTION_") && listings.length > 1)
    return choose("compare", "Compare the first two options side by side in your shortlist. Select Request viewing on your preferred home to ask about times.");
  if (!r.maxBudgetFils) return choose("budget", "What’s your maximum budget? You can also select Request viewing to ask about times.");
  return choose("view", "Select Request viewing on the first card to ask a broker for available times.");
}

export function financeAgent({ requirements: r, topic, hints: h, listings }: Brief): Advice {
  if (r.intent === "RENT" || r.intent === "SELL") return skip();
  const asked = topic === "MORTGAGE";
  if (!asked && r.paymentMethod !== "MORTGAGE" && !(h.annualRatePct !== undefined && h.termYears)) return skip();
  const input = MortgageInputSchema.safeParse({
    priceFils: listings[0]?.priceFils, annualRatePct: h.annualRatePct, termYears: h.termYears, downPaymentPct: h.downPaymentPct ?? 20,
  });
  if (!input.success) return { summary: { action: "askLoan" }, notes: asked ? topicNotes(topic, h, listings) :
    r.paymentMethod === "MORTGAGE" && listings.length ? ["Share your lender’s rate, loan term and down payment to compare monthly costs."] : [] };
  const { monthlyPaymentFils, upfrontFils } = mortgageEstimate(input.data);
  return {
    summary: { action: "estimate", monthlyFils: monthlyPaymentFils, upfrontFils, annualRatePct: h.annualRatePct,
      termYears: h.termYears, downPct: input.data.downPaymentPct, assumedDown: h.downPaymentPct === undefined },
    notes: mortgageEstimates(h, listings),
  };
}

export function investmentAgent({ requirements: r, topic, hints, listings }: Brief): Advice {
  if (r.intent === "RENT" || r.intent === "SELL") return skip();
  const rent = hints.annualRentFils;
  if (!rent && r.purpose !== "INVESTMENT" && topic !== "MARKET_OPINION") return skip();
  const lead = listings[0];
  if (!rent || !lead || !lead.priceFils) return { summary: { action: "askRent" }, notes: !rent && lead ?
    ["What rent do you expect per year? I can compare gross yields using your figure."] : [] };
  const { grossYieldPct } = grossYield(lead.priceFils, rent);
  return { summary: { action: "yield", grossYieldPct, annualRentFils: rent }, notes: yieldNotes(hints, listings) };
}
