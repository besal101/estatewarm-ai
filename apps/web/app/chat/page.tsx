"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { AudioLines, ArrowUp, ArrowUpRight, Building2, LayoutDashboard, MessageSquareText, Phone, Plus, SlidersHorizontal, Sparkles } from "lucide-react";
import type { WorkflowStep } from "@estateswarm/contracts";
import { ListingCard } from "../../components/listing-card";
import { PreferencesForm } from "../../components/preferences-form";
import { PreviewLead, VoicePanel, type Preview } from "../../components/voice-panel";
import { Workflow } from "../../components/workflow";
import { Modal, Portrait, Topbar } from "../../components/header";
import { Reply } from "../../components/reply";
import { describe, focusLabels, order, taskFor, type Stage } from "../../lib/workflow";
import {
  api, followRun, session, type ConversationState, type ConversationSummary, type Message,
  type Recommendation, type RunDetail, type Viewing,
} from "../../lib/api";

const stepsOf = (run: RunDetail | null): Stage => Object.fromEntries((run?.steps ?? []).map((s) => [s.agent, s]));
const fetchRun = (id: string) => api<RunDetail>(`/v1/runs/${id}`);
const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const examples = ["I want to buy near Dubai Hills for AED 1–2 million.", "Show me a 2BR to buy in Downtown Dubai under AED 5M.", "I want to rent in Dubai Hills under AED 100k."];

export default function ChatPage() {
  const [state, setState] = useState<ConversationState>();
  const [messages, setMessages] = useState<Message[]>([]);
  const [run, setRun] = useState<RunDetail | null>(null);
  const [shortlist, setShortlist] = useState<Recommendation[]>([]);
  const [viewings, setViewings] = useState<Viewing[]>([]);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [modal, setModal] = useState<"preferences" | "shortlist" | "history">();
  const [older, setOlder] = useState<RunDetail | null>(null);
  const [shown,setShown] = useState(12);
  const [active, setActive] = useState<string[]>([]);
  const [live, setLive] = useState<Stage>({});
  const [phase, setPhase] = useState(7);
  const [calling, setCalling] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const replies = useRef<Message[]>([]);
  useEffect(() => {
    if (state?.brokerActive) { setCalling(false); setPreview(undefined); }
  }, [state?.brokerActive]);
  const [replaying, setReplaying] = useState(false);
  const [pending, setPending] = useState("");
  const thread = useRef<HTMLDivElement>(null);
  const controller = useRef<AbortController | null>(null);
  const epoch = useRef(0);
  const id = state?.id;
  const playing = phase < 7;
  const disabled = busy || playing || !id || calling;
  const steps = busy ? live : stepsOf(run);
  const finish = useCallback(() => { setPhase(7); setReplaying(false); }, []);
  const close = () => setModal(undefined);

  const refresh = useCallback(async (conversation: string, token: number) => {
    const [msgs, st, vs] = await Promise.all([
      api<Message[]>(`/v1/conversations/${conversation}/messages`),
      api<ConversationState>(`/v1/conversations/${conversation}`),
      api<Viewing[]>(`/v1/conversations/${conversation}/viewings`),
    ]);
    const latest = st.latestRun ? await fetchRun(st.latestRun.id) : null;
    const cards = st.latestCompletedRunId && st.latestCompletedRunId !== latest?.id ? await fetchRun(st.latestCompletedRunId) : latest;
    if (token !== epoch.current) return;
    replies.current = msgs;
    setMessages(msgs); setState(st); setViewings(vs); setRun(latest);
    setShortlist(cards?.recommendations.filter((rec) => rec.listing.status === "AVAILABLE") ?? []);
    return latest;
  }, []);

  const watch = useCallback(async (conversation: string, runId: string, token: number) => {
    const signal = controller.current!.signal;
    const initial = await fetchRun(runId);
    if (signal.aborted || epoch.current !== token) return;
    setLive(stepsOf(initial));
    await followRun(runId, (event) => {
      if (epoch.current !== token) return;
      const {agent, step} = event.payload as {agent?: string; step?: WorkflowStep};
      if (agent && event.type === "task.started") setActive((list) => [...list, agent]);
      if (step) setLive((prev) => ({ ...prev, [step.agent]: step }));
    }, signal);
    if (signal.aborted || epoch.current !== token) return;
    const result = await refresh(conversation, token);
    if (epoch.current !== token) return;
    if (result?.status !== "COMPLETED" || reduced()) finish();
    if (result?.status === "FAILED") setError("This search failed. Please try again.");
    return result;
  }, [finish, refresh]);

  const open = useCallback(async (conversation?: string) => {
    const token = ++epoch.current;
    setBusy(true); setError(""); setActive([]); setLive({}); setText("");
    try {
      const chat = conversation ?? (await api<{conversationId: string}>("/v1/conversations", {method: "POST"})).conversationId;
      const latest = await refresh(chat, token);
      if (latest && ["QUEUED", "RUNNING"].includes(latest.status)) {
        setPhase(0);
        await watch(chat, latest.id, token);
      }
    } catch { setError("Could not open this conversation. Please refresh the page."); finish(); }
    finally { if (token === epoch.current) setBusy(false); }
  }, [refresh, watch, finish]);

  useEffect(() => {
    if (session.get()?.role !== "CUSTOMER") { window.location.href = "/"; return; }
    const ctrl = new AbortController();
    controller.current = ctrl;
    void api<{granted: boolean}>("/v1/consents").then((c) => setConsent(c.granted)).catch(() => {});
    void api<ConversationSummary[]>("/v1/conversations")
      .then((list) => { if (!ctrl.signal.aborted) void open(list[0]?.id); })
      .catch(() => setError("Could not load your conversations."));
    return () => { ctrl.abort(); epoch.current++; };
  }, [open]);

  useEffect(() => {
    if (!id || busy || playing) return;
    const timer = setInterval(() => void refresh(id, epoch.current).catch(() => {}), 5000);
    return () => clearInterval(timer);
  }, [id, busy, playing, refresh]);

  // Pace batched SSE events visually, never advancing past evidence received from the worker.
  const group = order[phase] ?? [];
  const known = group.filter((key) => steps[key]);
  const expected = phase === 2 ? steps.supervisor?.summary.plan?.length ?? 0 : phase === 4 ? 3 : 1;
  const advance = !busy || (phase < 5 && known.length >= expected && !(phase === 3 && !steps.rank));
  useEffect(() => {
    if (!advance || phase >= 6) return;
    const delay = reduced() || !known.length ? 0 : replaying ? [850, 950, 1650, 850, 1150, 1000][phase] : phase === 2 ? 650 : 300;
    const timer = setTimeout(() => setPhase(phase + 1), delay);
    return () => clearTimeout(timer);
  }, [advance, phase, known.length, replaying]);
  const latestReply = messages.find((m) => m.role === "ASSISTANT" && m.runId === run?.id);
  const showAnswer = phase === 7;
  useEffect(() => { if (phase === 6 && !latestReply) finish(); }, [phase, latestReply, finish]);
  useEffect(() => {
    const pane = thread.current;
    if (!pane) return;
    // Keep the latest exchange in view without fighting a buyer scrolling through earlier messages.
    const last = Array.from(pane.querySelectorAll<HTMLElement>(".buyerMsg")).at(-1);
    pane.scrollTop = preview || pending || !last ? pane.scrollHeight : last.offsetTop - 16;
  }, [messages.length, pending, showAnswer, id, preview?.matches[0]?.id]);

  async function start(path: "messages" | "preferences", body: unknown, buyerText = "", source?: "voice" | "demo", accepted?: (id:string) => void) {
    if (!id || ((busy || playing) && source !== "voice") || (calling && !source)) return;
    const token = ++epoch.current;
    close(); setBusy(true); setText(""); setError(""); setPending(buyerText);
    setLive({}); setActive([]); setPhase(0);
    try {
      const response = await api<{runId: string}>(`/v1/conversations/${id}/${path}`, {
        method: "POST", body, headers: {"idempotency-key": crypto.randomUUID()},
      });
      if (token !== epoch.current) return;
      accepted?.(response.runId);
      const result = await watch(id, response.runId, token);
      if (source && token === epoch.current) {
        finish();
        const reply = replies.current.find((m) => m.role === "ASSISTANT" && m.runId === response.runId);
        if (result?.id === response.runId && result.status === "COMPLETED" && reply) return { run: result, reply: reply.content };
      }
    } catch {
      if (token !== epoch.current) return;
      setError("Could not complete this search. Please check your connection."); setText(buyerText); finish();
    } finally { if (epoch.current === token) { setPending(""); setBusy(false); } }
  }
  function send(event: FormEvent) {
    event.preventDefault();
    if (text.trim()) void start("messages", {text: text.trim()}, text.trim());
  }
  async function viewingAction(call: () => Promise<unknown>) {
    if (!id) return;
    try { await call(); await refresh(id, epoch.current); }
    catch { setError("Could not update the viewing. Please check availability."); }
  }
  async function history(runId: string) {
    try { setOlder(await fetchRun(runId)); setModal("history"); }
    catch { setError("Could not load this workflow."); }
  }
  const card = (rec:Recommendation) => <ListingCard key={rec.listing.id} rec={rec}
    viewing={viewings.filter((v) => v.listingId === rec.listing.id).at(-1)}
    onRequest={() => void viewingAction(() => api(`/v1/conversations/${id}/viewings`, {
      method: "POST", body: {listingId: rec.listing.id}, headers: {"idempotency-key": crypto.randomUUID()},
    }))}
    onConfirm={(viewing, slot) => void viewingAction(() => api(`/v1/viewings/${viewing}/confirm`, { method: "POST", body: {slot} }))}/>;
  const cards = shortlist.slice(0,3).map(card);
  const showAll = () => { setShown(12); setModal("shortlist"); };
  const replay = () => {
    setActive([]); setReplaying(true); setPhase(0); setError("");
  };
  return <>
    <Topbar>
      <nav>
        <button className="currentTab" onClick={() => thread.current?.scrollTo({top: thread.current.scrollHeight, behavior: "smooth"})}><LayoutDashboard/>Workspace</button>
        <button onClick={showAll}><Building2/>Shortlist{cards.length > 0 && <span>{shortlist.length}</span>}</button>
        <button disabled={!state} onClick={() => setModal("preferences")}><SlidersHorizontal/>Preferences</button>
      </nav>
    </Topbar>
    <div className="workspace">
      <Workflow preview={!!preview} steps={preview ? Object.fromEntries(preview.steps.map((s) => [s.agent, s])) : steps} active={active} phase={preview ? 6 : phase}
        playing={playing && !preview} replaying={replaying} status={busy || preview ? undefined : run?.status}
        ready={playing || !!run || !!preview} requirements={preview?.requirements ?? (busy ? undefined : state?.requirements)} recommendations={busy || preview ? [] : run?.recommendations.length ? run.recommendations : shortlist} replay={calling ? undefined : replay} skip={finish}/>
      <section className="chat area">
        <div className="panelHead"><MessageSquareText size={20}/><h1>Conversation</h1>
          {!calling && <button className="replay voiceEntry" disabled={disabled || state?.brokerActive} onClick={() => setCalling(true)}><Phone size={15}/>Voice call</button>}
          <button className="replay newChat" onClick={() => void open()} disabled={disabled} aria-label="New conversation"><Plus size={17}/>New chat</button>
        </div>
        {state?.brokerActive && <div className="notice" data-testid="broker-notice">A broker has joined this conversation. Automatic replies are paused until they hand it back.</div>}
        {calling && id && !state?.brokerActive && <VoicePanel key={id} id={id} preview={preview} update={setPreview}
          submit={(text, source, accepted) => start("messages", { text, source }, text, source, accepted)} close={() => setCalling(false)}/>}
        <div className="thread" ref={thread}>
          {messages.length === 0 && calling && !preview?.matches.length && !pending && !busy && <div className="welcome voiceWelcome"><span className="spark"><AudioLines size={30}/></span><h2>Tell us what matters</h2><p>Try an area, budget and bedroom count. Include a mortgage rate and term or expected rent to compare costs.</p></div>}
          {messages.length === 0 && !calling && !pending && !busy && <div className="welcome">
            <span className="spark"><Sparkles/></span><h2>Find a property</h2>
            <p>Tell your team what you’re looking for, or try one of these Dubai searches.</p>
            {examples.map((example) => <button key={example} disabled={disabled} onClick={() => void start("messages", {text: example}, example)}>{example}<ArrowUpRight size={17}/></button>)}
          </div>}
          {messages.map((message) => {
            const current = message === latestReply && (!busy || replaying);
            if (current && phase < 6) return null;
            return <Reply key={message.id} message={message} animate={current && phase === 6} finish={finish}
              cards={current && run?.outcome === "SHORTLIST" && cards.length > 0}
              history={!current && message.runId && message.role === "ASSISTANT" ? () => void history(message.runId!) : undefined}/>;
          })}
          {preview && !pending && <PreviewLead preview={preview}/>}
          {pending && <div className="buyerMsg">{pending}</div>}
          {playing && phase < 6 && <div className="writing" role="status"><Sparkles size={16}/>{["Reading your brief", "Planning the search", "Checking sources", "Ranking properties", "Checking sales and finance", "Preparing the reply"][phase]}<i/><i/><i/></div>}
          {playing && phase < 6 && <div className="decisionFeed">
            {order.slice(0, phase).flat().map((key) => {
              const step = steps[key];
              if (!step) return null;
              const {task, face} = taskFor(key, step);
              const result = describe(step, busy ? undefined : state?.requirements);
              return <div key={key}>{face >= 0 ? <Portrait index={face}/> : <span className="spark"><SlidersHorizontal size={16}/></span>}
                <div><b>{task}</b> · {result[0]}{step.summary.insight && <small>{focusLabels[step.summary.insight.focus]}</small>}</div>
              </div>;
            })}
          </div>}
          {!playing && !preview && cards.length > 0 && <div className="matches"><div className="matchLabel">Your shortlist <span>{cards.length}</span>{shortlist.length > 3 && <button className="allMatches" onClick={showAll}>View all {shortlist.length} matches<ArrowUpRight size={14}/></button>}</div>{cards}</div>}
        </div>
        {error && <p className="FAILED" role="alert">{error}</p>}
        {!calling && <form className="composer" onSubmit={send}>
          <input aria-label="Message" placeholder="Ask about a property or refine your search…" value={text} onChange={(e) => setText(e.target.value)}/>
          <button className="send" aria-label="Send" disabled={disabled || !text.trim()}><ArrowUp size={21}/></button>
        </form>}
        <small className="disclaimer">{state && session.get()?.prov ? "PROV asking prices · Annual rents · Confirm availability with a broker." : "Demo listings and images are fictional. AI answers may contain errors."}</small>
      </section>
    </div>
    {modal === "preferences" && state && <Modal title="Your preferences" close={close}>
      <PreferencesForm requirements={state.requirements} disabled={disabled} onSave={(patch) => void start("preferences", {patch})}/>
      <label className="consent"><input type="checkbox" checked={consent} onChange={(e) => {
        const granted = e.target.checked; setConsent(granted);
        void api("/v1/consents", {method:"PUT", body:{channel:"CHAT", granted}}).catch(() => setConsent(!granted));
      }}/>Allow follow-ups in this chat</label>
    </Modal>}
    {modal === "shortlist" && <Modal title="Your shortlist" close={close}>
      {cards.length ? <div className="matches">{shortlist.slice(0,shown).map(card)}
        {shortlist.length > shown && <button onClick={() => setShown(shown+12)}>Show more · {shortlist.length - shown} remaining</button>}</div> : <p>Matching homes will appear here after your first search.</p>}
    </Modal>}
    {modal === "history" && older && <Modal title="Earlier response" close={close}>
      <Workflow steps={stepsOf(older)} recommendations={older.recommendations} phase={7} ready playing={false} replaying={false} status={older.status} skip={close}/>
    </Modal>}
  </>;
}
