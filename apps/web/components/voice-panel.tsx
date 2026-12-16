"use client";

import { useEffect, useRef, useState } from "react";
import { AudioLines, Check, Mic, MicOff, Phone, PhoneOff, Play, SkipForward, Volume2, VolumeX, X } from "lucide-react";
import type { WorkflowStep } from "@estateswarm/contracts";
import { api, type RequirementsDraft, type RunDetail } from "../lib/api";
import { VoiceConnection } from "../lib/voice";
import { advice } from "../lib/workflow";

export interface Preview {
  steps: WorkflowStep[];
  requirements: RequirementsDraft;
  matches: { id: string; title: string; priceFils: number; communityName: string; bedrooms: number | null; areaSqft: number | null; propertyType: string }[];
  outcome: string;
}
type Answer = { run: RunDetail; reply: string };
type Props = {
  id: string;
  preview?: Preview;
  update: (preview: Preview | undefined) => void;
  submit: (text: string, source: "voice" | "demo", accepted?: (id:string) => void) => Promise<Answer | undefined>;
  close: () => void;
};
const labels = {
  setup: "Voice call", connecting: "Connecting…", listening: "Listening", speaking: "Searching as you speak",
  finishing: "Finishing transcript", searching: "Verifying matches", muted: "Microphone off", reading: "AI speaking", complete: "Demo complete",
};
const money = (fils: number) => "AED " + Math.round(fils / 100).toLocaleString("en-US");
const phrases = ["I want to buy", " near Dubai Hills", " under two million", " for investment.",
  " My mortgage is five percent", " over twenty five years,", " with twenty percent down.", " I expect rent of AED 90,000 a year."];

export function VoicePanel({ id, preview, update, submit, close }: Props) {
  const base = "/v1/conversations/" + id + "/voice";
  const [enabled, setEnabled] = useState<boolean>();
  const [mode, setMode] = useState<keyof typeof labels>("setup");
  const [demo, setDemo] = useState(false);
  const [draft, setDraft] = useState("");
  const [sound, setSound] = useState(true);
  const [error, setError] = useState("");
  const [timing, setTiming] = useState("");
  const draftView = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const el = draftView.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [draft]);
  const [elapsed, setElapsed] = useState(0);
  const wave = useRef<HTMLSpanElement>(null);
  const connection = useRef<VoiceConnection | null>(null);
  const cleanup = useRef<() => void>(() => {});
  const aloud = useRef(true);
  const active = mode !== "setup" && mode !== "complete";

  useEffect(() => {
    const ctrl = new AbortController();
    void api<{ enabled: boolean }>(base, { signal: ctrl.signal })
      .then((res) => setEnabled(res.enabled)).catch(() => { if (!ctrl.signal.aborted) setEnabled(false); });
    const hide = (event: Event) => {
      if (document.hidden || event.type === "pagehide") {
        cleanup.current(); update(undefined); setMode("setup"); setError("Call stopped while this tab was hidden.");
      }
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", hide);
    return () => {
      ctrl.abort(); cleanup.current();
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", hide);
    };
  }, [base, update]);

  function start(demoCall: boolean) {
    cleanup.current();
    setError(""); setDraft(""); setDemo(demoCall); setElapsed(0); setTiming("");
    setMode(demoCall ? "speaking" : "connecting");
    const startTime = performance.now();
    const clock = setInterval(() => setElapsed(Math.floor((performance.now() - startTime) / 1000)), 1000);
    let stopped = false;
    let sequence = 0;
    let throttle: number | undefined;
    let lastStart = -Infinity;
    let inFlight = false;
    let lastText: string | undefined;
    let request: AbortController | undefined;
    let endedAt = 0;
    let turn = 0;
    let demoTimer: number | undefined;

    function reset() {
      sequence++;
      lastText = undefined;
      lastStart = -Infinity;
      inFlight = false;
      clearTimeout(throttle);
      request?.abort();
      update(undefined);
    }
    cleanup.current = () => {
      stopped = true;
      clearInterval(clock); clearTimeout(demoTimer); clearTimeout(throttle);
      request?.abort();
      connection.current?.close(); connection.current = null;
    };
    function failed(message: string) {
      if (stopped) return;
      cleanup.current(); update(undefined); setMode("setup"); setError(message);
    }
    function partial(raw: string, immediate = false) {
      if (stopped) return;
      const text = raw.trim();
      setDraft(text);
      if (text === lastText && !immediate) return;
      if (lastText !== undefined && !text.startsWith(lastText)) reset();
      lastText = text;
      clearTimeout(throttle);
      if (text.length > 2000) { reset(); return; }
      const search = () => {
        if (inFlight && !immediate) return;
        const version = ++sequence;
        lastStart = performance.now();
        inFlight = true;
        request?.abort();
        request = new AbortController();
        void api<Preview>(base + "/preview", { method: "POST", body: { text }, signal: AbortSignal.any([request.signal, AbortSignal.timeout(2000)]) })
          .then((result) => { if (!stopped && version === sequence) update(result); })
          .catch((e) => {
            if (stopped || version !== sequence) return;
            update(undefined);
            if (e instanceof Error && /401|403|404|409/.test(e.message)) failed("Call paused. Check the conversation.");
          }).finally(() => {
            if (stopped || version !== sequence) return;
            inFlight = false;
            if (lastText !== undefined && lastText !== text) {
              const pending = lastText;
              lastText = undefined;
              partial(pending);
            }
          });
      };
      const wait = immediate ? 0 : Math.max(0, 300 - (performance.now() - lastStart));
      if (!wait) search(); else throttle = window.setTimeout(search, wait);
    }
    async function final(text: string) {
      if (stopped) return;
      if (!text || text.length > 2000) {
        reset(); setDraft(""); setError(text ? "Please use a shorter request." : "I missed that. Please say it again."); return;
      }
      setMode("searching");
      partial(text, true);
      if (!demoCall) {
        const cycle = ++turn;
        setTiming("Checking your request…");
        return new Promise<string | undefined>((resolve) => {
          void submit(text, "voice", (runId) => resolve(!stopped && aloud.current ? runId : undefined))
            .then((answer) => {
              resolve(undefined);
              if (stopped || cycle !== turn) return;
              reset();
              if (!answer) setError("Check the last message before retrying.");
              else if (!aloud.current) setTiming("Updated matches in chat");
            }).catch(() => { resolve(undefined); if (cycle === turn) failed("Could not finish this turn."); });
        });
      }
      const answer = await submit(text, "demo");
      if (stopped) return;
      reset();
      if (!answer) { failed("Call stopped. Check the last message before retrying."); return; }
      setTiming("Reply in " + ((performance.now() - endedAt) / 1000).toFixed(1) + "s from turn end");
      clearInterval(clock); setMode("complete"); return;
    }
    if (demoCall) {
      let text = "";
      partial("");
      const play = (i: number) => {
        if (stopped) return;
        const phrase = phrases[i];
        if (!phrase) { endedAt = performance.now(); void final(text); return; }
        text += phrase; partial(text);
        demoTimer = window.setTimeout(() => play(i + 1), i === phrases.length - 1 ? 1550 : 890);
      };
      demoTimer = window.setTimeout(() => play(0), 450);
      return;
    }
    const call = connection.current = new VoiceConnection(base, {
      status: (next) => {
        if (stopped) return;
        setMode(next);
        if (next === "reading") setTiming("Voice reply in " + ((performance.now() - endedAt) / 1000).toFixed(1) + "s after transcription commit");
        if (next === "speaking" || next === "muted") { turn++; reset(); setError(""); setDraft(""); setTiming(""); }
        if (next === "finishing") endedAt = performance.now();
      },
      partial, final, failed,
      playbackError: () => setError("Spoken reply unavailable. You can keep talking or read the response in chat."),
      meter: (n) => wave.current?.style.setProperty("--level", String(n)),
    });
    void call.connect();
  }

  const end = () => { cleanup.current(); update(undefined); close(); };
  const toggle = () => { aloud.current = !aloud.current; setSound(aloud.current); if (!aloud.current) connection.current?.skip(); };
  const headline = mode === "complete" ? "Demo complete" : (demo && active ? "Demo · " : "") + labels[mode];
  return <section className="voicePanel" aria-label="Property call">
    <div className="callRow">
      <span className="voiceMark"><AudioLines size={19}/></span>
      <div className="callTitle"><b role="status">{headline}</b>
        <small>{active ? [Math.floor(elapsed / 60), elapsed % 60].map((v) => String(v).padStart(2, "0")).join(":") +
          (demo ? " · Simulated speech" : " · OpenAI Realtime") : mode === "complete" ? timing : "Hands-free property search"}</small>
      </div>
      {active && <span ref={wave} aria-hidden className={"wave " + (demo ? "simulation" : "")}>
        {[4,8,14,10,24,16,28,14,10,19,9,6].map((h,i) => <i key={i} style={{ height:h, animationDelay: -i * 0.13 + "s" }}/>)}
      </span>}
      {(!demo || !active) && <button aria-label={sound ? "Turn off spoken replies" : "Turn on spoken replies"} title="OpenAI spoken replies" onClick={toggle}>{sound ? <Volume2/> : <VolumeX/>}</button>}
      {active && !demo && <button aria-label={mode === "muted" ? "Unmute" : "Mute and discard draft"} disabled={!(["muted","listening","speaking","reading"].includes(mode))} onClick={() => connection.current?.mute()}>{mode === "muted" ? <MicOff/> : <Mic/>}</button>}
      <button className={active ? "hangup" : ""} onClick={end} aria-label={active ? "End call" : "Close call panel"}>{active ? <PhoneOff/> : <X/>}</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {!active ? <>
      <p>{enabled === false ? "Live calls are disabled. Try the scripted demo or enable OpenAI voice on the server." :
        "This is an AI voice. OpenAI processes microphone audio and generates spoken replies. Usage is billed and final transcripts are saved in chat. Speak to interrupt."}</p>
      <div className="callActions">
        <button className="primary" disabled={!enabled} onClick={() => start(false)}><Phone/>Start call</button>
        <button onClick={() => start(true)}><Play/>Try demo</button>
        <small>Demo saves a sample message without the mic.</small>
      </div></> : <>
      <p ref={draftView} className="transcript" dir="auto">{mode === "reading" ? "I’m listening while I speak. Jump in anytime." : mode === "muted" ? "Unmute to continue." : mode === "listening" ? timing || "Try “I want to buy near Dubai Hills under two million.”" : draft || "Waiting for speech…"}</p>
      {mode === "speaking" && !demo && <button className="finishTurn" onClick={() => connection.current?.finish()}><Check/>Finish turn</button>}
      {mode === "reading" && <button className="finishTurn" onClick={() => connection.current?.skip()}><SkipForward/>Skip reply</button>}
      {preview && <div className="liveMatches" data-testid="voice-preview">
        <b>Provisional matches</b>
        {preview.matches.length ? preview.matches.map((l) => <div key={l.id}><span>{l.title}</span><strong>{money(l.priceFils)}</strong></div>) :
          <span>{preview.outcome === "NEED_DETAILS" ? "Say buy or rent and an area." : preview.outcome === "SEARCH_FAILED" ? "Checking availability…" : "No exact matches yet."}</span>}
      </div>}
    </>}
  </section>;
}

export function PreviewLead({ preview }: { preview: Preview }) {
  const lead = preview.matches[0];
  if (!lead) return null;
  const prov = preview.steps.some((s) => s.summary.communityOnly);
  const image = lead.propertyType === "TOWNHOUSE" ? 4 : lead.bedrooms === 0 ? 3 : lead.communityName === "Downtown Dubai" ? 5 : 0;
  const metrics = preview.steps.filter((s) => s.summary.action === "estimate" || s.summary.action === "yield");
  return <aside className="previewLead" key={lead.id}>
    {prov ? <div className="provLead"><b>PROV</b><span>Provisional first match</span></div> : <div className="leadArt" style={{ backgroundPosition: `${image % 2 * 100}% ${Math.floor(image / 2) * 50}%` }}>
      <b>Provisional first match</b>
    </div>}
    <div className="leadCaption">
      <div><strong>{lead.title}</strong><span>{money(lead.priceFils)}</span></div>
      <small>{lead.communityName}{lead.areaSqft ? " · " + lead.areaSqft.toLocaleString("en-US") + " sq ft" : ""}{prov ? (preview.requirements.intent === "RENT" ? " · Annual rent" : " · Asking price") : " · Illustrative image"}</small>
      {metrics.length > 0 && <div className="leadSignals">
        {metrics.map((s) => <span key={s.agent}>{advice(s.summary)[0]}</span>)}<small>Illustrative estimates</small>
      </div>}
    </div>
  </aside>;
}
