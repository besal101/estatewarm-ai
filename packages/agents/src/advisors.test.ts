import { describe, expect, it } from "vitest";
import { mockExtract, spokenNumbers } from "@estateswarm/tools";
import { financeAgent, investmentAgent, salesAgent, type Brief } from "./advisors.js";
import { parseFinanceHints } from "./topic.js";

const question = "Buy a two-bedroom in Dubai Hills under two million. My mortgage is five percent over twenty five years with twenty percent down. I expect rent of AED 90,000 a year.";
const brief: Brief = {
  requirements: { currency: "AED", mandatoryPreferences: [], version: 1, ...mockExtract(question) },
  listings: [{ title: "Flat", priceFils: 150_000_000 }], topic: "SEARCH", hints: parseFinanceHints(question),
};
describe("commercial decisions", () => {
  it("understands spoken units and keeps rental income separate from buying intent", () => {
    expect(brief.requirements).toMatchObject({ bedrooms: 2, intent: "BUY", location: "Dubai Hills", maxBudgetFils: 200_000_000 });
    expect(mockExtract("under two and a half million").maxBudgetFils).toBe(250_000_000);
    expect(mockExtract("under nine hundred thousand").maxBudgetFils).toBe(90_000_000);
    expect(brief.hints).toEqual({ annualRatePct: 5, downPaymentPct: 20, termYears: 25, annualRentFils: 9_000_000 });
    expect(spokenNumbers("ninety thousand a year at four point five percent")).toBe("90k a year at 4.5%");
  });
  it("uses buyer inputs for mortgage and gross yield independently", () => {
    expect(financeAgent(brief).summary).toMatchObject({ action: "estimate", monthlyFils: 701508, upfrontFils: 36_000_000, assumedDown: false });
    expect(investmentAgent(brief).summary).toMatchObject({ action: "yield", grossYieldPct: 6 });
    expect(financeAgent({ ...brief, hints: parseFinanceHints("6% yield over 25 years") }).summary.action).toBe("askLoan");
    expect(investmentAgent({ ...brief, hints: {}, topic: "MARKET_OPINION" }).summary.action).toBe("askRent");
    const rental = { ...brief, requirements: { ...brief.requirements, intent: "RENT" as const } };
    expect([financeAgent(rental), investmentAgent(rental)].every((a) => a.summary.action === "skip")).toBe(true);
  });
  it("separates no results from unavailable sources and never books a viewing", () => {
    expect(salesAgent(brief).summary.action).toBe("view");
    expect(salesAgent({ ...brief, listings: [] }).summary.action).toBe("refine");
    expect(salesAgent({ ...brief, failed: true, listings: [] }).summary.action).toBe("retry");
    expect(salesAgent({ ...brief, topic: "OBJECTION_PRICE", listings: [...brief.listings, ...brief.listings] }).summary.action).toBe("compare");
  });
});
