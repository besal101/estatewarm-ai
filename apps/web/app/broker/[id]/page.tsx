"use client";

import { advice } from "../../../lib/workflow";
import type { WorkflowStep } from "@estateswarm/contracts";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { aed, api, type Approval, type DocumentItem, type Offer, type OpportunityDetail, type Viewing } from "../../../lib/api";

// One opportunity for review: requirements history, conversation, and a trace of every run.
export default function OpportunityPage() {
  const { id } = useParams<{ id: string }>();
  const [o, setO] = useState<OpportunityDetail | null>(null);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [viewings, setViewings] = useState<Viewing[]>([]);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [slots, setSlots] = useState(() => defaultSlots());
  const [followText, setFollowText] = useState("");
  const [offers, setOffers] = useState<Offer[]>([]);
  const [docs, setDocs] = useState<DocumentItem[]>([]);
  const [offerListing, setOfferListing] = useState("");
  const [offerAmount, setOfferAmount] = useState("");
  const [amendAmount, setAmendAmount] = useState("");
  const [evidence, setEvidence] = useState("");

  const load = useCallback(async () => {
    const detail = await api<OpportunityDetail>(`/v1/opportunities/${id}`);
    setO(detail);
    const [all, vs, os, ds] = await Promise.all([
      api<Approval[]>("/v1/approvals"),
      detail.conversationId ? api<Viewing[]>(`/v1/conversations/${detail.conversationId}/viewings`) : Promise.resolve([]),
      api<Offer[]>(`/v1/opportunities/${id}/offers`),
      api<DocumentItem[]>(`/v1/opportunities/${id}/documents`),
    ]);
    setOffers(os);
    setDocs(ds);
    setApprovals(all.filter((a) => a.opportunityId === id));
    setViewings(vs);
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  // Every action reloads the page data afterwards: the server stays the source of truth.
  async function act(call: () => Promise<unknown>) {
    setError("");
    try {
      await call();
    } catch {
      setError("That did not work. It may already have been decided, or the listing is gone.");
    }
    await load();
  }
  const post = (path: string, body?: unknown, headers?: Record<string, string>) =>
    api(`/v1/${path}`, { method: "POST", ...(body === undefined ? {} : { body }), ...(headers ? { headers } : {}) });
  const decide = (a: Approval, decision: "APPROVE" | "REJECT") =>
    act(() => post(`approvals/${a.id}/decision`, { decision, ...(decision === "APPROVE" ? { slots: slots.filter(Boolean).map((s) => new Date(s).toISOString()) } : {}) }));
  const draftOffer = () =>
    act(() =>
      post(`opportunities/${id}/offers`, { listingId: offerListing, amountFils: Math.round(Number(offerAmount) * 100), expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString() }, { "idempotency-key": crypto.randomUUID() }),
    );
  function say(event: FormEvent) {
    event.preventDefault();
    const text = note;
    setNote("");
    void act(() => post(`opportunities/${id}/broker-messages`, { text }, { "idempotency-key": crypto.randomUUID() }));
  }
  function scheduleFollowUp(event: FormEvent) {
    event.preventDefault();
    const text = followText;
    setFollowText("");
    void act(() => post(`opportunities/${id}/follow-ups`, { text, dueAt: new Date(Date.now() + 60_000).toISOString() }));
  }

  if (!o) return <p>Loading…</p>;
  return (
    <>
      <p>
        <Link href="/broker">← Pipeline</Link>
      </p>
      <h1>
        {o.customerName} <span className="muted">({o.stage})</span>
      </h1>

      {error && <p className="FAILED">{error}</p>}

      {approvals.map((a) => (
        <section key={a.id} className="panel" style={{ marginBottom: 12 }} data-testid="approval">
          {a.kind === "OFFER" ? (
            <>
              <strong>Approval needed: offer of {aed(Number(a.payload.amountFils))}</strong>
              <p className="muted">
                Expires {new Date(a.expiresAt).toLocaleString()}. Your approval covers exactly this amount, listing, customer and expiry; if the offer changes, it is cancelled. Someone other than the person who drafted it must approve.
              </p>
              <div className="actions">
                <button className="primary" onClick={() => void decide(a, "APPROVE")}>
                  Approve this offer
                </button>
                <button onClick={() => void decide(a, "REJECT")}>Reject</button>
              </div>
            </>
          ) : (
            <>
              <strong>Approval needed: customer wants a viewing</strong>
              <p className="muted">Expires {new Date(a.expiresAt).toLocaleString()}. Approving offers these times to the customer.</p>
              <div className="actions">
                {slots.map((s, i) => (
                  <input key={i} type="datetime-local" aria-label={`Slot ${i + 1}`} value={s} onChange={(e) => setSlots(slots.map((x, j) => (j === i ? e.target.value : x)))} />
                ))}
              </div>
              <div className="actions">
                <button className="primary" onClick={() => void decide(a, "APPROVE")} disabled={!slots.some(Boolean)}>
                  Approve and offer times
                </button>
                <button onClick={() => void decide(a, "REJECT")}>Reject</button>
              </div>
            </>
          )}
        </section>
      ))}

      {viewings.length > 0 && (
        <section className="panel" style={{ marginBottom: 12 }}>
          <strong>Viewings</strong>
          <ul data-testid="viewings">
            {viewings.map((v) => (
              <li key={v.id}>
                {v.status}
                {v.confirmedSlot && ` · ${new Date(v.confirmedSlot).toLocaleString()}`}
                {v.cancelReason && ` · ${v.cancelReason}`}
                <span className="muted"> (listing {v.listingId.slice(-4)})</span>
                {v.status === "CONFIRMED" && (
                  <button style={{ marginLeft: 8 }} onClick={() => void act(() => post(`viewings/${v.id}/complete`))}>
                    Mark as viewed
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="panel" style={{ marginBottom: 12 }} data-testid="deal-panel">
        <strong>Deal: {o.stage}</strong>
        <p className="muted">Nothing here contacts a seller, a registry or a bank. These buttons record what you did and enforce the order of steps.</p>

        {viewings.some((v) => v.status === "COMPLETED") && ["VIEWED", "NEGOTIATING"].includes(o.stage) && (
          <div className="actions">
            <select aria-label="Listing" value={offerListing} onChange={(e) => setOfferListing(e.target.value)}>
              <option value="">Viewed listing…</option>
              {viewings.filter((v) => v.status === "COMPLETED").map((v) => (
                <option key={v.id} value={v.listingId}>
                  Listing {v.listingId.slice(-4)}
                </option>
              ))}
            </select>
            <input aria-label="Offer amount (AED)" type="number" min="1" placeholder="Offer amount (AED)" value={offerAmount} onChange={(e) => setOfferAmount(e.target.value)} />
            <button onClick={() => void draftOffer()} disabled={!offerListing || !offerAmount}>
              Draft offer
            </button>
          </div>
        )}

        {offers.map((f) => (
          <div key={f.id} data-testid="offer" style={{ borderTop: "1px solid #eee", marginTop: 8, paddingTop: 8 }}>
            <strong>{aed(f.amountFils)}</strong> · {f.status} <span className="muted">· valid until {new Date(f.expiresAt).toLocaleString()}</span>
            <div className="actions">
              {f.status === "DRAFT" && <button onClick={() => void act(() => post(`offers/${f.id}/request-approval`))}>Request approval</button>}
              {["DRAFT", "PENDING_APPROVAL", "APPROVED"].includes(f.status) && (
                <>
                  <input aria-label="New amount (AED)" type="number" min="1" placeholder="New amount (AED)" value={amendAmount} onChange={(e) => setAmendAmount(e.target.value)} />
                  <button onClick={() => void act(() => post(`offers/${f.id}/amend`, { amountFils: Math.round(Number(amendAmount) * 100) }))} disabled={!amendAmount}>
                    Change amount (cancels any approval)
                  </button>
                </>
              )}
              {f.status === "APPROVED" && <button className="primary" onClick={() => void act(() => post(`offers/${f.id}/submit`))}>Record: I submitted this offer to the seller</button>}
              {f.status === "SUBMITTED" && (
                <>
                  <button onClick={() => void act(() => post(`offers/${f.id}/response`, { accepted: true }))}>Seller accepted</button>
                  <button onClick={() => void act(() => post(`offers/${f.id}/response`, { accepted: false }))}>Seller rejected</button>
                </>
              )}
            </div>
          </div>
        ))}

        {o.stage === "OFFER_ACCEPTED" && (
          <div className="actions">
            <button className="primary" onClick={() => void act(() => post(`opportunities/${id}/documentation/start`))}>
              Start documentation
            </button>
          </div>
        )}
        {docs.length > 0 && (
          <ul data-testid="documents">
            {docs.map((d) => (
              <li key={d.code}>
                {d.code} · {d.status}{" "}
                {d.status !== "VERIFIED" && o.stage === "DOCUMENTATION" && (
                  <button onClick={() => void act(() => post(`opportunities/${id}/documents/${d.code}`, { status: d.status === "PENDING" ? "RECEIVED" : "VERIFIED" }))}>
                    Mark {d.status === "PENDING" ? "received" : "verified"}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {o.stage === "DOCUMENTATION" && (
          <div className="actions">
            <button onClick={() => void act(() => post(`opportunities/${id}/transfer/start`))}>All documents verified: move to transfer</button>
          </div>
        )}
        {o.stage === "TRANSFER_PENDING" && (
          <div className="actions">
            <input aria-label="Transfer evidence reference" placeholder="Evidence reference from the registry" value={evidence} onChange={(e) => setEvidence(e.target.value)} />
            <button className="primary" onClick={() => void act(() => post(`opportunities/${id}/close`, { evidenceRef: evidence }))} disabled={!evidence.trim()}>
              Verify transfer and close
            </button>
          </div>
        )}
        {!["CLOSED_WON", "CLOSED_LOST"].includes(o.stage) && (
          <div className="actions">
            <button onClick={() => void act(() => post(`opportunities/${id}/hold`, { hold: o.stage !== "ON_HOLD" }))}>{o.stage === "ON_HOLD" ? "Resume" : "Put on hold"}</button>
            <button onClick={() => void act(() => post(`opportunities/${id}/lost`))}>Mark as lost</button>
          </div>
        )}
      </section>

      <section className="panel" style={{ marginBottom: 12 }}>
        <strong>{o.aiPaused ? "You have taken over this conversation. The AI is paused." : "The AI is answering this customer."}</strong>
        <div className="actions">
          {o.aiPaused ? (
            <button onClick={() => void act(() => post(`opportunities/${id}/release`))}>Hand back to the AI</button>
          ) : (
            <button onClick={() => void act(() => post(`opportunities/${id}/takeover`))}>Take over</button>
          )}
        </div>
        {o.aiPaused && (
          <form onSubmit={say} className="actions">
            <input aria-label="Message to customer" style={{ flex: 1 }} value={note} onChange={(e) => setNote(e.target.value)} />
            <button className="primary" type="submit" disabled={!note.trim()}>
              Send
            </button>
          </form>
        )}
        <form onSubmit={scheduleFollowUp} className="actions">
          <input aria-label="Follow-up text" style={{ flex: 1 }} placeholder="Follow-up message (sent in 1 minute, only if the customer allowed it)" value={followText} onChange={(e) => setFollowText(e.target.value)} />
          <button type="submit" disabled={!followText.trim()}>
            Schedule follow-up
          </button>
        </form>
      </section>

      <div className="layout">
        <section className="panel">
          <h2 style={{ fontSize: 18 }}>Conversation</h2>
          <div className="messages">
            {o.messages.map((m) => (
              <div key={m.id} className={`message ${m.role}`}>
                {m.role === "ASSISTANT" ? m.content.replace(/^[^\n]+\(AI assistant\)\n/, "") : m.content}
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

      {o.runs[0]?.status === "COMPLETED" && o.runs[0].tasks.some((task) => task.agent === "sales") && <section className="panel">
        <h2>Latest handoff</h2>
        {o.runs[0].tasks.filter((task) => task.attempt === o.runs[0]?.attempts && ["sales", "finance", "investment"].includes(task.agent) && task.summary.action !== "skip").map((task) => {
          const [title, detail] = advice(task.summary as WorkflowStep["summary"]);
          return <p key={task.agent}><strong>{title}</strong> · {detail}</p>;
        })}
      </section>}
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
                    <code style={{ fontSize: 12 }}>{JSON.stringify(t.summary, (k,v) => k === "persona" ? undefined : v)}</code>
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

// Tomorrow at 10:00, 11:00 and 12:00 local time, in the format datetime-local inputs use.
function defaultSlots(): string[] {
  return [10, 11, 12].map((hour) => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(hour, 0, 0, 0);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:00`;
  });
}
