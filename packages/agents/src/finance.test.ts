import { describe, expect, it } from "vitest";
import { mortgageEstimate } from "./finance.js";

describe("mortgageEstimate", () => {
  const base = { priceFils: 1_000_000_00, downPaymentPct: 20, annualRatePct: 5, termYears: 25 };

  it("matches a known annuity payment", () => {
    // AED 800,000 loan, 5%, 25 years -> AED 4,676.5/month (standard amortisation table value).
    const r = mortgageEstimate(base);
    expect(r.loanFils).toBe(800_000_00);
    expect(r.monthlyPaymentFils).toBeGreaterThan(467_000);
    expect(r.monthlyPaymentFils).toBeLessThan(468_000);
    // Interest = all payments minus the loan; the monthly figure is rounded to a fils, so allow 300 fils of drift.
    expect(Math.abs(r.totalInterestFils - (r.monthlyPaymentFils * 300 - r.loanFils))).toBeLessThanOrEqual(300);
  });

  it("handles a 0% rate and states its assumptions", () => {
    const r = mortgageEstimate({ ...base, annualRatePct: 0, termYears: 10 });
    expect(r.monthlyPaymentFils).toBe(Math.round(800_000_00 / 120));
    expect(r.totalInterestFils).toBe(0);
    expect(r.assumptions.length).toBeGreaterThan(1);
    expect(r.upfrontFils).toBe(200_000_00 + 40_000_00);
  });

  it("rejects nonsense input", () => {
    expect(() => mortgageEstimate({ ...base, downPaymentPct: 120 })).toThrow();
    expect(() => mortgageEstimate({ ...base, priceFils: 1.5 })).toThrow();
  });
});
