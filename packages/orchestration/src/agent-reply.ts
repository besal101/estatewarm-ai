import { groundAgentText, mortgageEstimate, grossYield, type FinanceHints, type NoteListing } from "@estateswarm/agents";
import type { RequirementsDraft } from "@estateswarm/contracts";
import type { AgentTool, ChatAgentProvider, Persona, WebAnswer } from "@estateswarm/tools";
import type { ResponseFacts } from "@estateswarm/tools";

const aed = (fils: number) => Math.round(fils / 100);
const host = (url: string) => new URL(url).hostname.replace(/^www\./, "");

export interface AgentTurn {
  agent: ChatAgentProvider;
  voice?: boolean;
  web?: WebAnswer;
  persona: Persona;
  question: string;
  requirements: RequirementsDraft;
  facts: ResponseFacts;
  previous: NoteListing[];
  hints: FinanceHints;
  maxSteps: number;
}

export type AgentReply = { ok: true; text: string; toolsUsed: string[] } | { ok: false; reason: string };

// The persona decides what to look up and writes the answer. Code keeps the guarantees:
// read-only tools with fixed shapes, rate/term/rent only from the buyer's own words, and every required
// disclaimer, source list and "demo data" note added by code, not by the model.
export async function runAgentReply(t: AgentTurn): Promise<AgentReply> {
  const shortlist = t.facts.shortlist.map((r) => ({
    title: r.title,
    priceAed: aed(r.priceFils),
    bedrooms: r.bedrooms,
    areaSqft: r.areaSqft ?? null,
    distanceKm: r.distanceMeters === undefined ? null : Math.round(r.distanceMeters / 100) / 10,
  }));
  const prior = t.previous.map((p) => ({ title: p.title, priceAed: aed(p.priceFils), bedrooms: p.bedrooms ?? null, areaSqft: p.areaSqft ?? null, distanceKm: p.distanceMeters === undefined ? null : Math.round(p.distanceMeters / 100) / 10 }));
  const knownPrices = new Set(t.requirements.intent !== "BUY" ? [] : [...shortlist.map((s) => s.priceAed), ...prior.map((p) => p.priceAed)]);

  const web = t.web;
  let mortgage: ReturnType<typeof mortgageEstimate> | undefined;

  const tools: AgentTool[] = [
    {
      name: "get_shortlist",
      description: "The listings found for this buyer this turn (ranked, best first) and what they were shown before. Prices are in AED.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      run: async () => ({ listings: shortlist, previouslyShown: prior }),
    },
    {
      name: "mortgage_estimate",
      description: "Monthly payment estimate for one of the listed prices. Only works if the buyer has stated BOTH an interest rate and a term in their message; otherwise ask them.",
      parameters: {
        type: "object",
        properties: { priceAed: { type: "number" }, annualRatePct: { type: "number" }, termYears: { type: "number" }, downPaymentPct: { type: "number" } },
        required: ["priceAed", "annualRatePct", "termYears"],
        additionalProperties: false,
      },
      run: async (a) => {
        if (!knownPrices.has(Number(a.priceAed))) throw new Error("priceAed must be the price of a listing from get_shortlist");
        if (t.hints.annualRatePct === undefined || t.hints.termYears === undefined) throw new Error("the buyer has not given a rate and a term; ask them, do not assume");
        const down = t.hints.downPaymentPct ?? 20;
        const e = mortgageEstimate({ priceFils: Number(a.priceAed) * 100, downPaymentPct: down, annualRatePct: t.hints.annualRatePct, termYears: t.hints.termYears });
        mortgage = e;
        return {
          priceAed: a.priceAed,
          ratePct: t.hints.annualRatePct,
          termYears: t.hints.termYears,
          downPaymentPct: down,
          downPaymentAssumed: t.hints.downPaymentPct === undefined,
          monthlyPaymentAed: aed(e.monthlyPaymentFils),
          loanAed: aed(e.loanFils),
          upfrontAed: aed(e.upfrontFils),
        };
      },
    },
    {
      name: "gross_yield",
      description: "Gross rental yield for one of the listed prices. Only works if the buyer has stated a rent with a period; otherwise ask them.",
      parameters: { type: "object", properties: { priceAed: { type: "number" }, annualRentAed: { type: "number" } }, required: ["priceAed", "annualRentAed"], additionalProperties: false },
      run: async (a) => {
        if (!knownPrices.has(Number(a.priceAed))) throw new Error("priceAed must be the price of a listing from get_shortlist");
        if (t.hints.annualRentFils === undefined || aed(t.hints.annualRentFils) !== Number(a.annualRentAed)) throw new Error("the buyer has not given that rent; ask them, do not assume");
        const y = grossYield(Number(a.priceAed) * 100, t.hints.annualRentFils);
        return { priceAed: a.priceAed, annualRentAed: a.annualRentAed, grossYieldPct: y.grossYieldPct, yearsOfRentToEqualPrice: y.paybackYears, note: "before service charges, empty months, fees and interest" };
      },
    },
  ];
  if (web) {
    tools.push({
      name: "web_research",
      description: "Read the cited, unverified market summary retrieved for this question.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      run: async () => ({ summary: web.summary, sourceCount: web.sources.length, note: "unverified" }),
    });
  }

  const r = t.requirements;
  const context = {
    outcome: t.facts.outcome,
    buyer: {
      intent: r.intent ?? null,
      location: r.location ?? null,
      budgetMinAed: r.minBudgetFils === undefined ? null : aed(r.minBudgetFils),
      budgetMaxAed: r.maxBudgetFils === undefined ? null : aed(r.maxBudgetFils),
      bedrooms: r.bedrooms ?? null,
      purpose: r.purpose ?? null,
      payment: r.paymentMethod ?? null,
    },
    listingsFound: shortlist.length,
    shortlist,
    reasonsForFirstPick: t.facts.highlights,
    source: t.facts.communityOnly ? "PROV" : "demo",
    radiusKm: t.facts.communityOnly || r.radiusMeters === undefined ? null : r.radiusMeters / 1000,
    radiusAssumed: !t.facts.communityOnly && r.radiusAssumed,
    unverifiedWebSummary: web?.summary,
    sourcesUnavailable: t.facts.unavailableSources,
    suggestedNextStep: t.facts.nextStep,
    questionsWorthAsking: t.facts.questions,
    figuresBuyerGave: {
      annualRatePct: t.hints.annualRatePct ?? null,
      termYears: t.hints.termYears ?? null,
      downPaymentPct: t.hints.downPaymentPct ?? null,
      annualRentAed: t.hints.annualRentFils === undefined ? null : aed(t.hints.annualRentFils),
    },
    amountFormat: "Full AED figures with commas, never shortened.",
  };

  try {
    const out = await t.agent.reply({ persona: t.persona, voice: t.voice, context, userText: t.question, tools, maxSteps: t.maxSteps });
    const checked = groundAgentText(out.text, out.observed, t.question);
    if (t.facts.communityOnly && /request viewing|fictional|demo data|\b\d+(?:\.\d+)?\s*km\b/i.test(out.text))
      return {ok:false, reason:"unsupported inventory claim"};
    if (!checked.ok) return { ok: false, reason: checked.reason };

    if (t.facts.outcome === "SHORTLIST" && shortlist[0]) {
      const lead = shortlist[0];
      const prices = out.text.replace(/,/g, "").match(/\d+(?:\.\d+)?/g)?.map(Number) ?? [];
      if (!prices.includes(lead.priceAed) && !out.text.toLowerCase().includes(lead.title.toLowerCase())) {
        return { ok: false, reason: "missing top recommendation" };
      }
    }

    // Everything below is written by code, not by the model.
    const lines = [out.text];
    if (t.facts.outcome === "SHORTLIST") {
      if (!t.facts.communityOnly && r.radiusAssumed && r.radiusMeters) lines.push(`I assumed a ${r.radiusMeters / 1000} km radius. You can change it in preferences.`);
      if (!t.facts.communityOnly && !/request viewing/i.test(out.text)) lines.push(t.facts.nextStep ?? "Select Request viewing on a property card to ask a broker for times.");
    }
    if (web) {
      lines.push("That's a summary of public web pages, not my opinion or financial advice, and I haven't verified it. Sources:");
      lines.push(...web.sources.map((s) => `- ${s.title} (${host(s.url)}): ${s.url}`));
    }
    if (mortgage) lines.push(...mortgage.assumptions, mortgage.disclaimer);
    if (t.facts.unavailableSources.length > 0) {
      lines.push(`Note: ${t.facts.unavailableSources.join(" and ")} ${t.facts.unavailableSources.length > 1 ? "were" : "was"} unavailable, so this answer is based on partial data.`);
    }
    if (shortlist.length > 0 && !t.facts.communityOnly) lines.push("Demo data: these listings are fictional.");
    return { ok: true, text: lines.join("\n"), toolsUsed: out.toolsUsed };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message.slice(0, 120) : "agent failed" };
  }
}
