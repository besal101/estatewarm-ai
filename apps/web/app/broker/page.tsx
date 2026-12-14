"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { aed, api, session, type OpportunitySummary } from "../../lib/api";

// Broker dashboard: every opportunity in the brokerage, newest activity first.
export default function BrokerPage() {
  const [items, setItems] = useState<OpportunitySummary[] | null>(null);

  useEffect(() => {
    if (!session.get() || session.get()?.role === "CUSTOMER") {
      window.location.href = "/";
      return;
    }
    void api<OpportunitySummary[]>("/v1/opportunities").then(setItems);
  }, []);

  if (!items) return <p>Loading…</p>;
  return (
    <>
      <h1>Pipeline</h1>
      <table>
        <thead>
          <tr>
            <th>Customer</th>
            <th>Stage</th>
            <th>Looking for</th>
            <th>Last run</th>
            <th>Updated</th>
          </tr>
        </thead>
        <tbody>
          {items.map((o) => {
            const r = o.requirements;
            return (
              <tr key={o.id} data-testid="opportunity-row">
                <td>
                  <Link href={`/broker/${o.id}`}>{o.customerName}</Link>
                </td>
                <td>{o.stage}</td>
                <td>
                  {r?.location ? `${r.intent?.toLowerCase() ?? "?"} near ${r.location}` : "—"}
                  {r?.maxBudgetFils !== undefined && ` · up to ${aed(r.maxBudgetFils)}`}
                </td>
                <td className={o.lastRun?.status}>{o.lastRun ? `${o.lastRun.status}${o.lastRun.outcome ? ` · ${o.lastRun.outcome}` : ""}` : "—"}</td>
                <td>{new Date(o.updatedAt).toLocaleString()}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {items.length === 0 && <p className="muted">No opportunities yet.</p>}
    </>
  );
}
