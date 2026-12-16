"use client";

import { useEffect, useRef, useState } from "react";
import anime from "animejs";
import { ArrowRight, Check, CircleAlert, Clock3, GitFork, Info, Layers3, MousePointerClick, RotateCcw, SkipForward } from "lucide-react";
import type { Recommendation, RequirementsDraft } from "../lib/api";
import { describe, focusLabels, order, team, taskFor, type Key, type Stage } from "../lib/workflow";
import { Modal, Portrait } from "./header";

type Props = {
  steps: Stage;
  preview?: boolean;
  phase: number;
  replaying: boolean;
  playing: boolean;
  ready: boolean;
  status?: string;
  requirements?: RequirementsDraft;
  replay?: () => void;
  skip: () => void;
  active?: string[];
  recommendations?: Recommendation[];
};

function Fork({ count, reverse, lit, center }: {center?: boolean; count: number; reverse?: boolean; lit: boolean}) {
  return <svg aria-hidden="true" className={`fork ${center ? "center" : ""} ${reverse ? "reverse" : ""} ${lit ? "lit" : ""}`} viewBox="0 0 1000 100" preserveAspectRatio="none">
    {Array.from({length: count}, (_, i) => {
      const x = (i + 0.5) * 1000 / count;
      const start = center || reverse ? 500 : 735;
      const path = `M${start} 0 V15 C${start} 75 ${x} 25 ${x} 85 V100`;
      return <g key={x}><path d={path}/>{lit && <path className="current" d={path}/>}</g>;
    })}
  </svg>;
}

export function Workflow({steps, preview, phase, replaying, playing, ready, status, requirements, replay, skip, active = [], recommendations = []}: Props) {
  const [selected, select] = useState<Key>();
  const el = useRef<HTMLDivElement>(null);
  const sort = steps.supervisor?.summary.topic;
  const sorting = sort === "OBJECTION_PRICE" ? "Lowest price first" : sort === "OBJECTION_SIZE" ? "Largest area first" :
    sort === "OBJECTION_DISTANCE" ? "Shortest distance first" : "Highest score first";
  const finished = status === "COMPLETED" && !playing;
  const failed = status === "FAILED" || status === "SUPERSEDED";
  const partial = Object.values(steps).some((s) => s?.status === "FAILED");
  const plan = steps.supervisor?.summary.plan;
  const agents = plan ?? (["inventory", "geo", "market"] as const);
  const compact = plan !== undefined && !plan.some((key) => key !== "web");
  const label = preview ? "Live preview" : replaying ? "Replaying" : playing ? "In progress" : failed ? (status === "FAILED" ? "Failed" : "Stopped") :
    finished ? (partial ? "Partial results" : "Complete") : "Ready";
  useEffect(() => {
    if (!el.current || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const nodes = el.current.querySelectorAll(".working .portrait, .working .rankIcon");
    if (!nodes.length) return;
    const motion = anime.timeline({ loop: true, direction: "alternate" })
      .add({ targets: nodes, translateY: [-1, -5], duration: 620, delay: anime.stagger(90), easing: "easeInOutSine" });
    return () => { motion.pause(); anime.remove(nodes); anime.set(nodes, {translateY: 0}); };
  }, [phase, playing, agents.length]);

  const node = (key: Key) => {
    const index = order.findIndex((group) => group.includes(key));
    const actual = steps[key];
    const done = actual && (phase > index || (phase === index && index === 2 && active.length > 0 && !replaying && !status));
    const working = !done && playing && phase === index && (actual || active.includes(key) || key === "requirements");
    const error = done && actual.status === "FAILED";
    const result = done ? describe(actual, requirements)[0] : working ? "Working…" : preview && key === "consultant" ? "Awaiting final" : ready ? playing ? "Waiting" : "No record" : team[key][2];
    const {face, task} = taskFor(key, actual);
    return <button key={key} className={`node ${key} ${done ? "done" : working ? "working" : "queued"} ${error ? "errorNode" : ""}`}
      data-testid={`agent-${key}`} onClick={() => select(key)} aria-label={`${task}. ${result}. View decision`}>
      <span className="bust">{face >= 0 ? <Portrait index={face}/> : <Layers3 className="rankIcon" size={18}/>}
        {done && <i className="tick">{error ? <CircleAlert size={14}/> : <Check size={12} strokeWidth={3.5}/>}</i>}
      </span>
      <span className="identity"><b>{task}</b></span>
      <span className="finding">{working && <i/>}{result}</span>
      {index === 2 && <span className="focusLabel">{done && actual.summary.insight ? focusLabels[actual.summary.insight.focus] : done && key === "web" ? "Public opinion" : ""}</span>}
    </button>;
  };
  const selectedStep = selected && steps[selected];
  const revealed = selected && selectedStep && phase > order.findIndex((group) => group.includes(selected));
  const person = selected && taskFor(selected, selectedStep);
  return <section className="workflow area" data-testid="progress">
    <div className="panelHead"><GitFork className="branchIcon" size={20}/><h2>Agent workflow</h2>
      <span role="status" className={`state ${playing ? "inMotion" : failed || partial ? "alert" : ""}`}><i/>{label}</span>
      {!replay ? null : replaying || (playing && status === "COMPLETED") ? <button className="replay" onClick={skip}><SkipForward size={15}/>Skip</button> :
        <button className="replay" onClick={replay} disabled={playing || !finished}><RotateCcw size={15}/>Replay</button>}
    </div>
    <div className="dots" ref={el}>
      <div className={`diagram ${compact ? "shortPath" : ""}`}>
        <div className="leaders">{node("requirements")}<div className="handover"><ArrowRight size={18}/></div>{node("supervisor")}</div>
        {agents.length > 0 && <>
          <Fork count={agents.length} lit={phase >= 2 && ready} />
          <div className={`specialists cols${agents.length}`}>{agents.map(node)}</div>
          <Fork count={agents.length} reverse lit={phase >= 3 && ready}/>
        </>}
        {!compact && node("rank")}
        {(!ready || playing || steps.sales) ? <>
          <Fork count={3} center lit={phase >= 4 && ready}/>
          <div className="advisors">{node("sales")}{node("finance")}{node("investment")}</div>
          <Fork count={3} center reverse lit={phase >= 5 && ready}/>
        </> : <div className="stem"/>}
        {node("consultant")}
      </div>
      <div className="hint"><MousePointerClick size={15}/>Select an agent to see their decision</div>
    </div>
    {selected && person && <Modal title="Step details" close={() => select(undefined)}>
      <div className="detailPerson">{person.face >= 0 ? <Portrait index={person.face}/> : <Layers3/>}<div><h3>{person.task}</h3></div></div>
      {revealed && selectedStep ? <>
        {preview && <small>Provisional decision · updated as you speak</small>}
        <h3>{describe(selectedStep, requirements)[0]}</h3><p>{describe(selectedStep, requirements)[1]}</p>
        {selected === "rank" && recommendations.length > 0 && <div className="ranked">
          <b>{sorting}</b>
          {recommendations.slice(0, 3).map((rec) => <div key={rec.listing.id}>
            <span>{rec.rank}. {rec.listing.title}</span><strong>{Math.round(rec.score * 100)}%</strong>
            <progress aria-label={rec.listing.title} max={1} value={rec.score}/>
          </div>)}
          <small>Scores reflect the available evidence. A match score is not a probability.</small>
        </div>}
        <div className="metadata"><Clock3 size={16}/>{selectedStep.durationMs} ms
          <span>{selectedStep.status === "FAILED" ? "Source unavailable" : selectedStep.summary.insight?.mode === "model" || selectedStep.summary.agentic ? "AI analysis" :
            selectedStep.summary.insight?.mode === "fallback" ? "Rules after model fallback" : selected === "rank" ? "Deterministic" : selectedStep.summary.insight || selectedStep.summary.action ? "Rules" : "Recorded step"}</span></div>
      </> : <p><Info size={16}/> {team[selected][2]}. The result will appear here when this step finishes.</p>}
    </Modal>}
  </section>;
}
