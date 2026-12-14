"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { api, type OpportunityDetail } from "../../../lib/api";

// One opportunity for review: requirements history, conversation, and a trace of every run.
export default function OpportunityPage() {
  const { id } = useParams<{ id: string }>();
  const [o, setO] = useState<OpportunityDetail | null>(null);

  useEffect(() => {
    void api<OpportunityDetail>(`/v1/opportunities/${id}`).then(setO);
  }, [id]);

  if (!o) return <p>Loading…</p>;
  return (
    <>
      <p>
        <Link href="/broker">← Pipeline</Link>
      </p>
      <h1>
        {o.customerName} <span className="muted">({o.stage})</span>
      </h1>

      <div className="layout">
        <section className="panel">
          <h2 style={{ fontSize: 18 }}>Conversation</h2>
          <div className="messages">
            {o.messages.map((m) => (
              <div key={m.id} className={`message ${m.role}`}>
                {m.content}
              </div>
            ))}
          </div>
        </section>
        <section className="panel">
          <h2 style={{ fontSize: 18 }}>Requirements history</h2>
          {o.requirementsHistory.map((h) => (
            <details key={h.version} open={h.version === o.requirementsHistory[0]?.version}>
              <summary>
                v{h.version} · {new Date(h.createdAt).toLocaleString()}
              </summary>
              <pre style={{ fontSize: 12, whiteSpace: "pre-wrap" }}>{JSON.stringify(h.requirements, null, 2)}</pre>
            </details>
          ))}
        </section>
      </div>

      <h2 style={{ fontSize: 18 }}>Runs (agent traces)</h2>
      {o.runs.map((run) => (
        <section key={run.id} className="panel" style={{ marginBottom: 12 }} data-testid="run-trace">
          <strong className={run.status}>{run.status}</strong> {run.outcome && `· ${run.outcome}`} · requirements v{run.requirementsVersion} · attempt{" "}
          {run.attempts} · {new Date(run.createdAt).toLocaleString()}
          <table style={{ marginTop: 8 }}>
            <thead>
              <tr>
                <th>Agent</th>
                <th>Status</th>
                <th>Duration</th>
                <th>Summary</th>
              </tr>
            </thead>
            <tbody>
              {run.tasks.map((t, i) => (
                <tr key={i}>
                  <td>{t.agent}</td>
                  <td className={t.status}>
                    {t.status}
                    {t.errorCode && ` (${t.errorCode})`}
                  </td>
                  <td>{t.durationMs} ms</td>
                  <td>
                    <code style={{ fontSize: 12 }}>{JSON.stringify(t.summary)}</code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </>
  );
}
