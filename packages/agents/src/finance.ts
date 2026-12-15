import { z } from "zod";

// Finance tool: plain arithmetic in code, never the LLM. All money is integer fils.
// Every number comes with the assumptions behind it. This is an illustration, not financial advice.

export const MortgageInputSchema = z.object({
  priceFils: z.number().int().positive(),
  downPaymentPct: z.number().min(0).max(100),
  annualRatePct: z.number().min(0).max(30), // the buyer or broker supplies it; we never invent a market rate
  termYears: z.number().int().min(1).max(40),
  transferFeePct: z.number().min(0).max(10).default(4), // assumption: verify the current Dubai Land Department fee
});
export type MortgageInput = z.input<typeof MortgageInputSchema>;

// Gross rental yield from a rent the BUYER (or broker) supplies. We have no verified rent data, so we never guess one.
export function grossYield(priceFils: number, annualRentFils: number) {
  if (!(priceFils > 0) || !(annualRentFils > 0)) throw new Error("price and rent must be positive");
  return { grossYieldPct: Math.round((annualRentFils / priceFils) * 1000) / 10, paybackYears: Math.round((priceFils / annualRentFils) * 10) / 10 };
}

export function mortgageEstimate(input: MortgageInput) {
  const i = MortgageInputSchema.parse(input);
  const downPaymentFils = Math.round((i.priceFils * i.downPaymentPct) / 100);
  const loanFils = i.priceFils - downPaymentFils;
  const n = i.termYears * 12;
  const r = i.annualRatePct / 100 / 12;
  // Standard annuity formula; at 0% the payment is just the loan spread evenly.
  const monthly = r === 0 ? loanFils / n : (loanFils * r) / (1 - (1 + r) ** -n);
  const monthlyPaymentFils = Math.round(monthly);
  return {
    loanFils,
    downPaymentFils,
    monthlyPaymentFils,
    totalInterestFils: Math.max(0, Math.round(monthly * n) - loanFils),
    transferFeeFils: Math.round((i.priceFils * i.transferFeePct) / 100),
    upfrontFils: downPaymentFils + Math.round((i.priceFils * i.transferFeePct) / 100),
    assumptions: [
      `Fixed rate of ${i.annualRatePct}% for the whole ${i.termYears}-year term (real rates change).`,
      `Transfer fee assumed at ${i.transferFeePct}% of the price. Other fees (agency, mortgage registration, valuation, insurance) are not included.`,
      "Lender approval, eligibility and the maximum loan are not checked.",
    ],
    disclaimer: "Illustrative estimate only, not financial or legal advice. A broker or lender must confirm the real figures.",
  };
}
