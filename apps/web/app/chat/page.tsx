"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ListingCard } from "../../components/listing-card";
import { PreferencesForm } from "../../components/preferences-form";
import {
  api,
  followRun,
  session,
  type ConversationState,
  type ConversationSummary,
  type Message,
  type Recommendation,
  type RequirementsPatch,
  type RunDetail,
  type RunEvent,
  type Viewing,
} from "../../lib/api";

const AGENT_LABELS: Record<string, string> = {
  inventory: "community listings",
  geo: "nearby listings",
  market: "market comparables",
  consultant: "reply",
};

// One short line per progress event. Concise action summaries only, no model reasoning.
function describe(e: RunEvent): string | null {
  const agent = AGENT_LABELS[String(e.payload.agent)] ?? String(e.payload.agent);
  switch (e.type) {
    case "task.started":
      return e.payload.agent === "consultant" ? "Writing a reply…" : `Checking ${agent}…`;
    case "task.completed":
      return e.payload.agent === "supervisor" ? null : `✓ ${agent}`;
    case "task.failed":
      return `✗ ${agent} unavailable (${String(e.payload.errorCode)})`;
    case "shortlist.ready":
      return `Ranked ${String(e.payload.count)} listings`;
    default:
      return null;
  }
}

export default function ChatPage() {
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [state, setState] = useState<ConversationState | null>(null);
  const [shortlist, setShortlist] = useState<Recommendation[]>([]);
  const [progress, setProgress] = useState<string[]>([]);
  const [viewings, setViewings] = useState<Viewing[]>([]);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false); // the first conversation is loaded; before that, "New conversation" would race with it
  const [text, setText] = useState("");
  const started = useRef(false);
  const stop = useRef(new AbortController());

  // Reload everything from the API. The server is the source of truth, so a reload or
  // reconnect simply replaces what we show: no message can appear twice.
  const refresh = useCallback(async (id: string) => {
    const [msgs, st, vs] = await Promise.all([
      api<Message[]>(`/v1/conversations/${id}/messages`),
      api<ConversationState>(`/v1/conversations/${id}`),
      api<Viewing[]>(`/v1/conversations/${id}/viewings`),
    ]);
    setMessages(msgs);
    setViewings(vs);
    setState(st);
    setShortlist(st.latestCompletedRunId ? (await api<RunDetail>(`/v1/runs/${st.latestCompletedRunId}`)).recommendations.slice(0, 3) : []);
    return st;
  }, []);

  const watch = useCallback(
    async (id: string, runId: string) => {
      setBusy(true);
      setProgress([]);
      await followRun(
        runId,
        (e) => {
          const line = describe(e);
          if (line) setProgress((p) => [...p, line]);
        },
        stop.current.signal,
      );
      await refresh(id);
      setBusy(false);
      setProgress([]);
    },
    [refresh],
  );

  const open = useCallback(
    async (id: string) => {
      setConversationId(id);
      const st = await refresh(id);
      // Reloaded the page while a run was still going? Keep following it.
      if (st.latestRun && (st.latestRun.status === "QUEUED" || st.latestRun.status === "RUNNING")) await watch(id, st.latestRun.id);
    },
    [refresh, watch],
  );

  async function newConversation() {
    const { conversationId: id } = await api<{ conversationId: string }>("/v1/conversations", { method: "POST" });
    await open(id);
  }

  useEffect(() => {
    if (started.current) return; // React runs effects twice in development; do this once
    started.current = true;
    if (session.get()?.role !== "CUSTOMER") {
      window.location.href = "/";
      return;
    }
    const controller = stop.current;
    void api<{ granted: boolean }>("/v1/consents").then((c) => setConsent(c.granted));
    (async () => {
      const list = await api<ConversationSummary[]>("/v1/conversations");
      if (list[0]) await open(list[0].id);
      else await newConversation();
      setReady(true);
    })();
    return () => controller.abort();
  }, []);

  // Picks up broker messages, approvals and follow-ups that arrive while the buyer is just reading.
  useEffect(() => {
    if (!conversationId || busy) return;
    const timer = setInterval(() => void refresh(conversationId).catch(() => undefined), 5000);
    return () => clearInterval(timer);
  }, [conversationId, busy, refresh]);

  async function viewingAction(call: () => Promise<unknown>) {
    if (!conversationId) return;
    try {
      await call();
    } catch {
      setProgress(["That did not work (for example, the listing may have just been taken). Please try again."]);
    }
    await refresh(conversationId);
  }
  const requestViewing = (listingId: string) =>
    viewingAction(() =>
      api(`/v1/conversations/${conversationId}/viewings`, { method: "POST", body: { listingId }, headers: { "idempotency-key": crypto.randomUUID() } }),
    );
  const confirmViewing = (viewingId: string, slot: string) => viewingAction(() => api(`/v1/viewings/${viewingId}/confirm`, { method: "POST", body: { slot } }));
  async function changeConsent(granted: boolean) {
    setConsent(granted);
    await api("/v1/consents", { method: "PUT", body: { channel: "CHAT", granted } }).catch(() => setConsent(!granted));
  }

  // Messages and preference edits both create a turn. A fresh Idempotency-Key per action
  // means a network retry of the same request is recognised and not processed twice.
  async function startTurn(path: "messages" | "preferences", body: unknown) {
    if (!conversationId) return;
    setBusy(true);
    try {
      const { runId } = await api<{ runId: string }>(`/v1/conversations/${conversationId}/${path}`, {
        method: "POST",
        body,
        headers: { "idempotency-key": crypto.randomUUID() },
      });
      await refresh(conversationId); // shows the buyer's message right away
      await watch(conversationId, runId);
    } catch {
      setBusy(false);
      setProgress(["Something went wrong. Please try again."]);
    }
  }

  function send(event: FormEvent) {
    event.preventDefault();
    if (!text.trim()) return;
    const message = text;
    setText("");
    void startTurn("messages", { text: message });
  }

  return (
    <div className="layout">
      <section>
        <div className="panel">
          <div style={{ display: "flex", justifyContent: "space-between" }}>
            <h1 style={{ margin: 0, fontSize: 20 }}>Find a property</h1>
            <button onClick={() => void newConversation()} disabled={busy || !ready}>
              New conversation
            </button>
          </div>
          {state?.brokerActive && (
            <div className="notice" data-testid="broker-notice">
              A broker has joined this conversation. Automatic replies are paused until they hand it back.
            </div>
          )}
          <div className="messages" aria-live="polite">
            {messages.length === 0 && <p className="muted">Try: “I want to buy near Dubai Hills for AED 1–2 million.”</p>}
            {messages.map((m) => (
              <div key={m.id} className={`message ${m.role}`} data-testid="message">
                {m.content}
              </div>
            ))}
          </div>
          <div className="progress" aria-live="polite" data-testid="progress">
            {progress.map((line, i) => (
              <div key={i}>{line}</div>
            ))}
          </div>
          <form onSubmit={send} style={{ display: "flex", gap: 8 }}>
            <input aria-label="Message" style={{ flex: 1 }} value={text} onChange={(e) => setText(e.target.value)} disabled={busy} />
            <button className="primary" type="submit" disabled={busy || !text.trim()}>
              Send
            </button>
          </form>
        </div>
        <div className="cards">
          {shortlist.map((rec) => (
            <ListingCard
              key={rec.listing.id}
              rec={rec}
              viewing={viewings.filter((v) => v.listingId === rec.listing.id).at(-1)}
              onRequest={() => void requestViewing(rec.listing.id)}
              onConfirm={(id, slot) => void confirmViewing(id, slot)}
            />
          ))}
        </div>
      </section>
      {state && (
        <aside>
          <PreferencesForm requirements={state.requirements} disabled={busy} onSave={(patch: RequirementsPatch) => void startTurn("preferences", { patch })} />
          <div className="panel" style={{ marginTop: 12 }}>
            <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 0 }}>
              <input type="checkbox" style={{ width: "auto", margin: 0 }} checked={consent} onChange={(e) => void changeConsent(e.target.checked)} />
              Allow follow-ups in this chat
            </label>
            <p className="muted">You can turn this off at any time. Nothing is sent by email or phone.</p>
          </div>
        </aside>
      )}
    </div>
  );
}
