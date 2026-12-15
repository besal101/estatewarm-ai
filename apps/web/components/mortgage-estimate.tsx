"use client";

import { useState, type FormEvent } from "react";
import { aed, api, type MortgageResult } from "../lib/api";

// Calls the API's finance tool: the numbers come from code, not from an AI model.
// There is no default interest rate on purpose: the buyer enters the rate they were quoted.
export function MortgageEstimate({ priceFils }: { priceFils: number }) {
  const [down, setDown] = useState("20");
  const [rate, setRate] = useState("");
  const [years, setYears] = useState("25");
  const [result, setResult] = useState<MortgageResult | null>(null);
  const [error, setError] = useState(false);

  async function calculate(event: FormEvent) {
    event.preventDefault();
    setError(false);
    try {
      setResult(
        await api<MortgageResult>("/v1/finance/mortgage", {
          method: "POST",
          body: { priceFils, downPaymentPct: Number(down), annualRatePct: Number(rate), termYears: Number(years) },
        }),
      );
    } catch {
      setResult(null);
      setError(true);
    }
  }

  return (
    <details>
      <summary className="muted">Mortgage estimate</summary>
      <form onSubmit={calculate}>
        <label>
          Down payment (%)
          <input type="number" min="0" max="100" step="any" value={down} onChange={(e) => setDown(e.target.value)} required />
        </label>
        <label>
          Interest rate per year (%), as quoted by your lender
          <input type="number" min="0" max="30" step="any" value={rate} onChange={(e) => setRate(e.target.value)} required />
        </label>
        <label>
          Term (years)
          <input type="number" min="1" max="40" step="1" value={years} onChange={(e) => setYears(e.target.value)} required />
        </label>
        <div className="actions">
          <button type="submit">Calculate</button>
        </div>
      </form>
      {error && <p className="muted">Check the numbers and try again.</p>}
      {result && (
        <div data-testid="mortgage-result">
          <p>
            <strong>{aed(result.monthlyPaymentFils)}</strong> per month on a {aed(result.loanFils)} loan
          </p>
          <p className="muted">
            Upfront: {aed(result.upfrontFils)} (down payment + transfer fee). Total interest: {aed(result.totalInterestFils)}.
          </p>
          <ul className="muted">
            {result.assumptions.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
          <p className="muted">{result.disclaimer}</p>
        </div>
      )}
    </details>
  );
}
