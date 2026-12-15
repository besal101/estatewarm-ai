import type { RequirementsPatch } from "@estateswarm/contracts";

// Labeled buyer messages. Each result must equal `expected` exactly, so an invented preference fails.
export const EVAL_CASES: { text: string; expected: RequirementsPatch }[] = [
  {
    text: "I want to buy near Dubai Hills for AED 1–2 million.",
    expected: { intent: "BUY", location: "Dubai Hills", minBudgetFils: 100_000_000, maxBudgetFils: 200_000_000 },
  },
  { text: "my budget is 10 million", expected: { maxBudgetFils: 1_000_000_000 } },
  { text: "2 bedrooms please", expected: { bedrooms: 2 } },
  { text: "change max budget to 1.5M", expected: { maxBudgetFils: 150_000_000 } },
  { text: "within 2 km", expected: { radiusMeters: 2000 } },
  { text: "it's an investment, I'll pay cash", expected: { purpose: "INVESTMENT", paymentMethod: "CASH" } },
  { text: "I would pay in mortgage. What is the mortgage procedure?", expected: { paymentMethod: "MORTGAGE" } },
  { text: "thanks!", expected: {} },
];
