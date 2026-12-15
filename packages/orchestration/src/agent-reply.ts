import { groundAgentText, mortgageEstimate, grossYield, type FinanceHints, type NoteListing, type RankedListing } from "@estateswarm/agents";
import type { RequirementsDraft } from "@estateswarm/contracts";
import type { AgentTool, ChatAgentProvider, Persona, WebAnswer, WebResearchProvider } from "@estateswarm/tools";
import type { ResponseFacts } from "@estateswarm/tools";

const aed = (fils: number) => Math.round(fils / 100);
const host = (url: string) => new URL(url).hostname.replace(/^www\./, "");

export interface AgentTurn {
  agent: ChatAgentProvider;
  web: WebResearchProvider;
  persona: Persona;
  question: string;
  requirements: RequirementsDraft;
  facts: ResponseFacts;
  ranked: RankedListing[];
  previous: NoteListing[];
  hints: FinanceHints;
  maxSteps: number;
}

export type AgentReply = { ok: true; text: string; toolsUsed: string[] } | { ok: false; reason: string };

// The persona decides what to look up and writes the answer. Code keeps the guarantees:
// read-only tools with fixed shapes, rate/term/rent only from the buyer's own words, and every required
// disclaimer, source list and "demo data" note added by code, not by the model.
export async function runAgentReply(t: AgentTurn): Promise<AgentReply> {
  const shortlist = t.ranked.slice(0, 5).map((r) => ({
    id: r.listing.id,
    title: r.listing.title,
    priceAed: aed(r.listing.priceFils),
    bedrooms: r.listing.bedrooms,
    areaSqft: r.listing.areaSqft ?? null,
    distanceKm: r.listing.distanceMeters === undefined ? null : Math.round(r.listing.distanceMeters / 100) / 10,
  }));
  const prior = t.previous.map((p) => ({ title: p.title, priceAed: aed(p.priceFils), bedrooms: p.bedrooms ?? null, areaSqft: p.areaSqft ?? null, distanceKm: p.distanceMeters === undefined ? null : Math.round(p.distanceMeters / 100) / 10 }));
  const knownPrices = new Set([...shortlist.map((s) => s.priceAed), ...prior.map((p) => p.priceAed)]);

  let web: WebAnswer | undefined;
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
    {
      name: "web_research",
      description: "Search the web for what public sources say about a market or investment question. Use once, only for opinion or outlook questions. The result is unverified.",
      parameters: { type: "object", properties: { question: { type: "string" } }, required: ["question"], additionalProperties: false },
      run: async (a) => {
        if (web) throw new Error("already searched this turn");
        web = await t.web.answer(String(a.question).slice(0, 500), t.requirements.location, t.persona);
        return { summary: web.summary, sourceCount: web.sources.length, note: "unverified; do not repeat links, they are added automatically" };
      },
    },
  ];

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
    sourcesUnavailable: t.facts.unavailableSources,
    questionsWorthAsking: t.facts.questions,
    figuresBuyerGave: {
      annualRatePct: t.hints.annualRatePct ?? null,
      termYears: t.hints.termYears ?? null,
      downPaymentPct: t.hints.downPaymentPct ?? null,
      annualRentAed: t.hints.annualRentFils === undefined ? null : aed(t.hints.annualRentFils),
    },
    writeAmountsLike: "AED 1,250,000 (full figure with commas; never 1.25M)",
  };

  try {
    const out = await t.agent.reply({ persona: t.persona, context, userText: t.question, tools, maxSteps: t.maxSteps });
    const checked = groundAgentText(out.text, out.observed, t.question);
    if (!checked.ok) return { ok: false, reason: checked.reason };

    // Everything below is written by code, not by the model.
    const lines = [out.text];
    if (web) {
      lines.push("That's a summary of public web pages, not my opinion or financial advice, and I haven't verified it. Sources:");
      lines.push(...web.sources.map((s) => `- ${s.title} (${host(s.url)}): ${s.url}`));
    }
    if (mortgage) lines.push(...mortgage.assumptions, mortgage.disclaimer);
    if (t.facts.unavailableSources.length > 0) {
      lines.push(`Note: ${t.facts.unavailableSources.join(" and ")} ${t.facts.unavailableSources.length > 1 ? "were" : "was"} unavailable, so this answer is based on partial data.`);
    }
    if (shortlist.length > 0 && (t.facts.outcome === "SHORTLIST" || out.toolsUsed.includes("get_shortlist"))) lines.push("Demo data: these listings are fictional.");
    return { ok: true, text: lines.join("\n"), toolsUsed: out.toolsUsed };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message.slice(0, 120) : "agent failed" };
  }
}
