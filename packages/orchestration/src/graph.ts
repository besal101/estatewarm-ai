import { PROV_TENANT } from "@estateswarm/db";
import { namedAreaAgent, provAskingPrices, salesAgent, financeAgent, investmentAgent, type Brief, type Advice, analyzeSource, resolveLocation, salesHighlights, SHORTLIST_SIZE, consultantAgent, decideFacts, geoAgent, inventoryAgent, marketAgent, planTasks, rankListings, reorderForObjection, runTask, topicNotes } from "@estateswarm/agents";
import type { Insight, FinanceHints, RankedListing, ResearchDeps, ResearchTask, TaskResult, Topic } from "@estateswarm/agents";
import { RequirementsSchema, type AgentContext, type Listing, type RequirementsDraft, type RunOutcome } from "@estateswarm/contracts";
import { runAgentReply } from "./agent-reply.js";
import { personaFor, personaLabel, templateResponse, type ChatAgentProvider, type Comparable, type ConsultantReply, type LlmProvider, type ResolvedLocation, type SpecialistProvider, type WebAnswer, type WebResearchProvider } from "@estateswarm/tools";
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";

// All selected sources run in the same LangGraph superstep. Each writes its own
// channel. The shared rank successor runs once, after the slowest branch settles.
// Opinion research joins the same barrier and cannot affect ranking.
type Analyzed<T> = TaskResult<T> & { insight?: Insight };

const RunState = Annotation.Root({
  ctx: Annotation<AgentContext>,
  requirements: Annotation<RequirementsDraft>,
  question: Annotation<string>,
  voice: Annotation<boolean>({ reducer: (_, value) => value, default: () => false }),
  topic: Annotation<Topic>, // what the buyer's message is about (mortgage question, objection, ...)
  hints: Annotation<FinanceHints>, // rate / term / down payment the buyer stated
  answerOnly: Annotation<boolean>, // keep the existing cards for follow-up questions
  previousIds: Annotation<string[]>, // what the buyer was last shown, for answers that refer to it
  plan: Annotation<ResearchTask[]>,
  inventoryResult: Annotation<Analyzed<Listing[]>>,
  geoResult: Annotation<Analyzed<{ location?: ResolvedLocation; listings: Listing[] }>>,
  marketResult: Annotation<Analyzed<Comparable[]>>,
  webResult: Annotation<TaskResult<WebAnswer>>, // what the web says, for opinion questions only
  ranked: Annotation<RankedListing[]>,
  salesAdvice: Annotation<Advice>,
  financeAdvice: Annotation<Advice>,
  investmentAdvice: Annotation<Advice>,
  reply: Annotation<ConsultantReply & { outcome: RunOutcome }>,
});
type State = typeof RunState.State;

export interface TaskRecord {
  agent: string;
  status: "SUCCESS" | "PARTIAL" | "FAILED";
  durationMs: number;
  errorCode?: string | undefined;
  summary: Record<string, unknown>;
}

export interface GraphDeps extends ResearchDeps {
  llm: LlmProvider;
  web: WebResearchProvider;
  agent?: ChatAgentProvider | undefined; // when set, the persona writes the reply itself (see agent-reply.ts)
  specialist?: SpecialistProvider;
  taskTimeoutMs: number;
  record: (task: TaskRecord) => Promise<void>; // persists each agent's result as soon as it finishes
  taskStarted: (agent: string) => Promise<void>; // progress event for the UI
}

export function buildRunGraph(deps: GraphDeps) {
  // Bound each lookup by the remaining run time.
  const timeoutFor = (ctx: AgentContext) => Math.max(1, Math.min(deps.taskTimeoutMs, Date.parse(ctx.deadline) - Date.now()));
  // The supervisor only plans research when intent and location are known, so this parse succeeds there.
  const full = (s: State) => RequirementsSchema.parse(s.requirements);

  const record = (r: TaskResult, summary: Record<string, unknown>) =>
    deps.record({ agent: r.agent, status: r.status, durationMs: r.durationMs, errorCode: r.errorCode, summary });

  // Scope the shared geocoding request to this invocation. No tenant or turn cache.
  const targets = new WeakMap<AgentContext, Promise<ResolvedLocation>>();
  function target(s: State) {
    let pending = targets.get(s.ctx);
    if (!pending) {
      pending = resolveLocation(deps, s.ctx.tenantId, full(s).location);
      targets.set(s.ctx, pending);
    }
    return pending;
  }

  // Source evidence is sufficient to rank. Let voice calls use the first pick
  // while optional wording suggestions are in flight. Keep them per invocation.
  const pending = new WeakMap<AgentContext, Map<ResearchTask, Promise<Insight | undefined>>>();
  const isProv = (s: State) => s.ctx.tenantId === PROV_TENANT;
  const early = (s: State) => s.voice && s.topic === "SEARCH" && !Object.values(s.hints).some((v) => v !== undefined) &&
    !/\b(?:mortgage|financ\w*|yield|loan|payment|interest|return|roi|compare|why|which|what|how)\b/i.test(s.question);
  async function analyze<T>(s: State, source: ResearchTask, r: TaskResult<T>, rows: (Listing | Comparable)[], summary: Record<string, unknown>) {
    const started = Date.now();
    const remaining = Math.min(deps.taskTimeoutMs - r.durationMs, Date.parse(s.ctx.deadline) - started - 1000);
    const work = async () => {
      const insight = source === "geo" && isProv(s) ? undefined :
        await analyzeSource(deps.specialist, source, s.question, full(s), rows, remaining);
      await record({ ...r, durationMs: r.durationMs + Date.now() - started }, {
        ...summary, insight, ...(isProv(s) ? {communityOnly:true} : {}),
      });
      return insight;
    };
    if (!early(s)) return { ...r, insight: await work() };
    let tasks = pending.get(s.ctx);
    if (!tasks) { tasks = new Map(); pending.set(s.ctx,tasks); }
    const analysis = work();
    void analysis.catch(() => {}); // rethrown when joining below, even on a very fast rejection
    tasks.set(source,analysis);
    return r;
  }

  async function advise(s: State, agent: "sales" | "finance" | "investment", decide: (brief: Brief) => Advice) {
    await deps.taskStarted(agent);
    const started = Date.now();
    const result = decide({
      requirements: s.requirements, topic: s.topic, hints: s.hints,
      listings: (s.ranked ?? []).slice(0, SHORTLIST_SIZE).map((r) => r.listing),
      failed: s.inventoryResult?.status === "FAILED" && s.geoResult?.status === "FAILED",
    });
    await deps.record({ agent, status: "SUCCESS", durationMs: Date.now() - started, summary: {...result.summary,...(isProv(s) ? {communityOnly:true} : {})} });
    return result;
  }

  return new StateGraph(RunState)
    .addNode("supervisor", async (s) => {
      const started = Date.now();
      await deps.taskStarted("supervisor");
      const plan = planTasks(s.requirements);
      await deps.record({ agent: "supervisor", status: "SUCCESS", durationMs: Date.now() - started, summary: { plan: s.topic === "MARKET_OPINION" && s.requirements.intent !== "SELL" ? [...plan, "web"] : plan, topic: s.topic } });
      return { plan };
    })
    .addNode("inventory", async (s) => {
      await deps.taskStarted("inventory");
      const r = await runTask(s.ctx, "inventory", timeoutFor(s.ctx), () => inventoryAgent(deps, s.ctx.tenantId, full(s)));
      return { inventoryResult: await analyze(s, "inventory", r, r.data ?? [], { found: r.data?.length ?? 0 }) };
    })
    .addNode("geo", async (s) => {
      await deps.taskStarted("geo");
      const r = await runTask<{location?: ResolvedLocation; listings: Listing[]}>(s.ctx, "geo", timeoutFor(s.ctx), async () => {
        if (!isProv(s)) return geoAgent(deps, s.ctx.tenantId, full(s), target(s));
        const district = await namedAreaAgent(deps,s.ctx.tenantId,full(s),"all");
        return {data:{listings:district.data}, evidence:district.evidence};
      });
      return { geoResult: await analyze(s, "geo", r, r.data?.listings ?? [], { found: r.data?.listings.length ?? 0 }) };
    })
    .addNode("market", async (s) => {
      await deps.taskStarted("market");
      const r = await runTask(s.ctx, "market", timeoutFor(s.ctx), () => isProv(s) ? provAskingPrices(deps,s.ctx.tenantId,full(s)) : marketAgent(deps, s.ctx.tenantId, full(s), target(s)));
      return { marketResult: await analyze(s, "market", r, r.data ?? [], { comparables: r.data?.length ?? 0 }) };
    })
    .addNode("web", async (s) => {
      await deps.taskStarted("web");
      // The question goes out redacted and capped; the only place name is the one the buyer already gave.
      // A web search is slower than the other tasks, so it gets what is left of the run's deadline (at most 30 s).
      const budget = Math.max(1, Math.min(30_000, Date.parse(s.ctx.deadline) - Date.now() - 500));
      const r = await runTask(s.ctx, "web", budget, async () => {
        const data = await deps.web.answer(s.question, s.requirements.location, personaFor(s.topic, s.requirements.purpose));
        return { data, evidence: data.sources.map((x) => ({ source: "web", sourceId: x.url, observedAt: new Date().toISOString() })) };
      });
      await record(r, { sources: r.data?.sources.length ?? 0 });
      return { webResult: r };
    })
    .addNode("rank", async (s) => {
      if (!s.plan.length) return { ranked: [] }; // web-only question without search criteria
      await deps.taskStarted("rank");
      const started = Date.now();
      const ok = <T>(r: TaskResult<T> | undefined) => (r?.status === "SUCCESS" ? r.data : undefined);
      const geo = ok(s.geoResult);
      const ranked = reorderForObjection(rankListings({
        candidates: [...(ok(s.inventoryResult) ?? []), ...(geo?.listings ?? [])],
        requirements: full(s),
        location: geo?.location,
        comparables: isProv(s) ? undefined : ok(s.marketResult),
        now: new Date(),
      }), s.topic);
      await deps.record({ agent: "rank", status: "SUCCESS", durationMs: Date.now() - started, summary: { matched: ranked.length, ...(isProv(s) ? {communityOnly:true} : {}),
        ...(early(s) && ranked[0] ? { spokenListingId: ranked[0].listing.id, spokenPrice: ranked[0].listing.priceFils, followUp:s.previousIds.length > 0 } : {}) } });
      return { ranked };
    })
    .addNode("sales", async (s) => ({ salesAdvice: await advise(s, "sales", salesAgent) }))
    .addNode("finance", async (s) => ({ financeAdvice: await advise(s, "finance", financeAgent) }))
    .addNode("investment", async (s) => ({ investmentAdvice: await advise(s, "investment", investmentAgent) }))
    .addNode("consultant", async (s) => {
      const tasks = pending.get(s.ctx);
      const insights = await Promise.all([tasks?.get("inventory"),tasks?.get("geo"),tasks?.get("market")]);
      pending.delete(s.ctx);
      await deps.taskStarted("consultant");
      const started = Date.now();
      const ran: (TaskResult | undefined)[] = [s.inventoryResult, s.geoResult, s.marketResult, s.webResult];
      const results = ran.filter((r) => r !== undefined);
      const ranked = s.ranked ?? [];
      const shown = ranked.slice(0, SHORTLIST_SIZE).map((r) => r.listing);
      const previous = s.previousIds.flatMap((id) => shown.filter((l) => l.id === id));
      const sameCards = s.previousIds.length === shown.length && s.previousIds.every((id, i) => id === shown[i]?.id);
      const answerOnly = s.answerOnly && sameCards && ranked.length > 0;
      const web = s.webResult?.status === "SUCCESS" ? s.webResult.data : undefined;
      const objection = ({ OBJECTION_PRICE: "PRICE", OBJECTION_DISTANCE: "DISTANCE", OBJECTION_SIZE: "SIZE" } as const)[s.topic as "OBJECTION_PRICE"];
      const persona = personaFor(s.topic, s.requirements.purpose);
      const rental = s.requirements.intent === "RENT";
      const intro = rental && (s.topic === "MORTGAGE" || s.topic === "MARKET_OPINION")
        ? ["These are rental listings. To compare financing or investment yields, tell me which area you want to buy in."]
        : s.topic === "MORTGAGE" ? [] : topicNotes(s.topic, s.hints, shown, web);
      intro.push(...s.financeAdvice.notes);
      if (s.topic !== "MARKET_OPINION") intro.push(...s.investmentAdvice.notes);
      const facts = decideFacts(s.requirements, s.plan, results, ranked, {
        intro: s.requirements.intent === "SELL" ? [] : intro,
        ...(objection ? { objection } : {}),
        answeredOnly: answerOnly,
        persona,
      });
      if (isProv(s)) {
        facts.communityOnly = true;
        if (s.requirements.radiusMeters && !s.requirements.radiusAssumed && s.plan.length) {
          await deps.record({agent:"consultant",status:"SUCCESS",durationMs:Date.now()-started,summary:{outcome:"NEED_DETAILS"}});
          return {reply:{outcome:"NEED_DETAILS" as const,citedListingIds:[],
            text: personaLabel(persona) + "\nI can check PROV by building or community, but I can’t verify that distance. Say “search by community” to remove the radius."}};
        }
      }
      if (isProv(s)) facts.nextStep = facts.outcome === "NO_MATCHES" ? "Would another community work for you?" : "You can compare other matches in your shortlist.";
      else if (s.salesAdvice.nextStep) facts.nextStep = s.salesAdvice.nextStep;
      if (ranked.length) facts.highlights = salesHighlights(ranked[0], full(s), {
        inventory: insights[0] ?? s.inventoryResult?.insight, geo: insights[1] ?? s.geoResult?.insight, market: insights[2] ?? s.marketResult?.insight,
      }, s.marketResult?.data ?? []);
      // Agentic path: the persona calls tools and writes the reply; anything that fails the checks falls back below.
      let agentic: Awaited<ReturnType<typeof runAgentReply>> | undefined;
      const budget = Date.parse(s.ctx.deadline) - Date.now() - 1000;
      const canWrite = ["SHORTLIST", "NO_MATCHES", "NEED_DETAILS", "ANSWERED"].includes(facts.outcome);
      // Deliver calculated figures and their assumptions verbatim.
      const calculated = s.financeAdvice.summary.action === "estimate" || s.investmentAdvice.summary.action === "yield";
      if (deps.agent && !(rental && (s.topic === "MORTGAGE" || s.topic === "MARKET_OPINION")) && !calculated && budget > 0 && (!s.webResult || web) && canWrite) {
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<{ ok: false; reason: string }>((resolve) => {
          timer = setTimeout(() => resolve({ ok: false, reason: "agent timed out" }), budget);
        });
        // Reserve one decision for extraction, one per specialist, and one for opinion research.
        const maxSteps = deps.specialist && s.plan.length ? (s.webResult ? 2 : 3) : 5;
        agentic = await Promise.race([
          runAgentReply({ agent: deps.agent, voice: s.voice, web, persona, question: s.question, requirements: s.requirements, facts, previous, hints: s.hints, maxSteps }),
          timeout,
        ]);
        clearTimeout(timer);
      }
      if (agentic?.ok) {
        await deps.record({
          agent: "consultant",
          status: "SUCCESS",
          durationMs: Date.now() - started,
          summary: { ...(isProv(s) ? {communityOnly:true} : {}), outcome: facts.outcome, topic: s.topic, persona: persona.name, agentic: true, toolsUsed: agentic.toolsUsed },
        });
        const cited = facts.outcome === "SHORTLIST" ? facts.shortlist.map((l) => l.id) : [];
        return { reply: { text: `${personaLabel(persona)}\n${agentic.text}`, citedListingIds: cited, outcome: facts.outcome } };
      }
      // Once the agent has spent its budget, fall back locally without another paid call.
      const reply = calculated || agentic || Date.parse(s.ctx.deadline) - Date.now() < 1000
        ? { ...templateResponse(facts), grounded: true }
        : await consultantAgent(deps.llm, facts);
      await deps.record({
        agent: "consultant",
        status: "SUCCESS",
        durationMs: Date.now() - started,
        summary: { ...(isProv(s) ? {communityOnly:true} : {}), outcome: facts.outcome, topic: s.topic, persona: persona.name, grounded: reply.grounded, cited: reply.citedListingIds, ...(agentic && !agentic.ok ? { agentFellBack: agentic.reason } : {}) },
      });
      // The buyer always sees who is talking, and that it is an AI.
      return { reply: { text: `${personaLabel(persona)}\n${reply.text}`, citedListingIds: reply.citedListingIds, outcome: facts.outcome } };
    })
    .addEdge(START, "supervisor")
    .addConditionalEdges("supervisor", (s) => {
      if (s.topic === "MARKET_OPINION" && s.requirements.intent !== "SELL") return [...s.plan, "web" as const];
      return s.plan.length ? s.plan : ["rank" as const];
    }, ["inventory", "geo", "market", "web", "rank"])
    .addEdge("inventory", "rank")
    .addEdge("geo", "rank")
    .addEdge("market", "rank")
    .addEdge("web", "rank")
    .addEdge("rank", "sales")
    .addEdge("rank", "finance")
    .addEdge("rank", "investment")
    .addEdge(["sales", "finance", "investment"], "consultant")
    .addEdge("consultant", END)
    .compile();
}
