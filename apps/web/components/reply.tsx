"use client";

import { useEffect, useState } from "react";
import { History } from "lucide-react";
import type { Message } from "../lib/api";
import { Portrait } from "./header";

function Text({body, animate, finish}: {body: string; animate: boolean; finish: () => void}) {
  const [length, setLength] = useState(0);
  useEffect(() => {
    if (!animate) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { finish(); return; }
    let frame = 0;
    const start = performance.now();
    const draw = () => {
      const next = Math.ceil((performance.now() - start) / Math.min(14, 1800 / body.length));
      setLength(next);
      if (next < body.length) frame = requestAnimationFrame(draw);
      else finish();
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [body, animate, finish]);
  const text = animate ? body.slice(0, length) : body;
  return <div className={animate ? "printing" : ""} aria-busy={animate}>
    {text.split("\n").map((line, i) => <p key={i} className={line.startsWith("Demo data") ? "muted" : ""}>
      {line.split(/(AED [\d,]+(?:\.\d+)?)/g).map((piece, j) => j % 2 ? <strong key={j}>{piece}</strong> : piece)}
    </p>)}
  </div>;
}

export function Reply({message, cards, animate, finish, history}: {
  message: Message; cards: boolean; animate: boolean; finish: () => void; history?: () => void;
}) {
  const {content, role} = message;
  if (role === "USER") return <div className="buyerMsg" data-testid="message">{content}</div>;
  const lines = content.split("\n");
  const signed = lines[0]?.endsWith("(AI assistant)");
  const byline = signed ? lines.shift()! : "";
  const market = byline.includes("Market Analyst");
  const investor = byline.includes("Investment Advisor");
  const task = market ? "Market analysis" : investor ? "Investment analysis" : "Property consultation";
  // The template's numbered shortlist is represented by the interactive cards directly below.
  const body = lines.filter((line) => !cards || !/^\d+\. .+: AED [\d,]+/.test(line)).join("\n");
  return <article className="answer">
    <div className="byline">
      {signed && <Portrait index={market ? 6 : investor ? 7 : 5}/>}
      <strong>{signed ? task : role === "BROKER" ? "Broker" : "Assistant"}</strong>
      {signed && <small>AI</small>}
      {history && <button className="icon" title="View this workflow" aria-label="View this workflow" onClick={history}><History size={16}/></button>}
    </div>
    <div className="replyText" data-testid="message"><Text body={body} animate={animate} finish={finish}/></div>
  </article>;
}
