import { consultantAgent, decideFacts, geoAgent, inventoryAgent, marketAgent, planTasks, rankListings, reorderForObjection, runTask, topicNotes } from "@estateswarm/agents";
import type { FinanceHints, NoteListing, RankedListing, ResearchDeps, ResearchTask, TaskResult, Topic } from "@estateswarm/agents";
import { RequirementsSchema, type AgentContext, type Listing, type RequirementsDraft, type RunOutcome } from "@estateswarm/contracts";
import { runAgentReply } from "./agent-reply.js";
import { personaFor, personaLabel, type ChatAgentProvider, type Comparable, type ConsultantReply, type LlmProvider, type ResolvedLocation, type WebAnswer, type WebResearchProvider } from "@estateswarm/tools";
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";

// One turn of the agent swarm as a LangGraph graph:
//
//   START -> supervisor -+-> inventory --+
//                        +-> geo --------+-> rank -> consultant -> END
//                        +-> market -----+
//                        +-------------------------> consultant   (nothing to research)
//
// The supervisor picks which research nodes run; they run in parallel (fan-out) and `rank`
// waits for all of them (fan-in). Every research node catches its own failures, so a failing
// provider gives a partial result instead of a crashed run.

// The graph's shared state. Each node returns only the keys it changes.
// Parallel nodes write DIFFERENT keys, so no merge logic ("reducer") is needed.
const RunState = Annotation.Root({
  ctx: Annotation<AgentContext>,
  requirements: Annotation<RequirementsDraft>,
  question: Annotation<string>, // the buyer's message, used only for web research
  topic: Annotation<Topic>, // what the buyer's message is about (mortgage question, objection, ...)
  hints: Annotation<FinanceHints>, // rate / term / down payment the buyer stated
  research: Annotation<boolean>, // false: answer without searching (nothing changed in the requirements)
  previous: Annotation<NoteListing[]>, // what the buyer was last shown, for answers that refer to it
  plan: Annotation<ResearchTask[]>,
  inventoryResult: Annotation<TaskResult<Listing[]>>,
  geoResult: Annotation<TaskResult<{ location: ResolvedLocation; listings: Listing[] }>>,
  marketResult: Annotation<TaskResult<Comparable[]>>,
  webResult: Annotation<TaskResult<WebAnswer>>, // what the web says, for opinion questions only
  ranked: Annotation<RankedListing[]>,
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
  taskTimeoutMs: number;
  record: (task: TaskRecord) => Promise<void>; // persists each agent's result as soon as it finishes
  taskStarted: (agent: string) => Promise<void>; // progress event for the UI
}

export function buildRunGraph(deps: GraphDeps) {
  // Never wait past the run's overall deadline.
  const timeoutFor = (ctx: AgentContext) => Math.max(1, Math.min(deps.taskTimeoutMs, Date.parse(ctx.deadline) - Date.now()));
  // The supervisor only plans research when intent and location are known, so this parse succeeds there.
  const full = (s: State) => RequirementsSchema.parse(s.requirements);

  const record = (r: TaskResult, summary: Record<string, unknown>) =>
    deps.record({ agent: r.agent, status: r.status, durationMs: r.durationMs, errorCode: r.errorCode, summary });

  return new StateGraph(RunState)
    .addNode("supervisor", async (s) => {
      const started = Date.now();
      const plan = s.research ? await planTasks(deps.llm, s.requirements) : [];
      await deps.record({ agent: "supervisor", status: "SUCCESS", durationMs: Date.now() - started, summary: { plan, topic: s.topic } });
      return { plan };
    })
    .addNode("inventory", async (s) => {
      await deps.taskStarted("inventory");
      const r = await runTask(s.ctx, "inventory", timeoutFor(s.ctx), () => inventoryAgent(deps, s.ctx.tenantId, full(s)));
      await record(r, { found: r.data?.length ?? 0 });
      return { inventoryResult: r };
    })
    .addNode("geo", async (s) => {
      await deps.taskStarted("geo");
      const r = await runTask(s.ctx, "geo", timeoutFor(s.ctx), () => geoAgent(deps, s.ctx.tenantId, full(s)));
      await record(r, { location: r.data?.location.name, found: r.data?.listings.length ?? 0 });
      return { geoResult: r };
    })
    .addNode("market", async (s) => {
      await deps.taskStarted("market");
      const r = await runTask(s.ctx, "market", timeoutFor(s.ctx), () => marketAgent(deps, s.ctx.tenantId, full(s)));
      await record(r, { comparables: r.data?.length ?? 0 });
      return { marketResult: r };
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
    .addNode("rank", (s) => {
      const ok = <T>(r: TaskResult<T> | undefined) => (r?.status === "SUCCESS" ? r.data : undefined);
      const geo = ok(s.geoResult);
      const ranked = rankListings({
        candidates: [...(ok(s.inventoryResult) ?? []), ...(geo?.listings ?? [])],
        requirements: full(s),
        location: geo?.location,
        comparables: ok(s.marketResult),
        now: new Date(),
      });
      return { ranked: reorderForObjection(ranked, s.topic) };
    })
    .addNode("consultant", async (s) => {
      await deps.taskStarted("consultant");
      const started = Date.now();
      const ran: (TaskResult | undefined)[] = [s.inventoryResult, s.geoResult, s.marketResult];
      const results = ran.filter((r) => r !== undefined);
      const ranked = s.ranked ?? [];
      const shown = ranked.slice(0, 3).map((r) => ({ title: r.listing.title, priceFils: r.listing.priceFils }));
      const objection = ({ OBJECTION_PRICE: "PRICE", OBJECTION_DISTANCE: "DISTANCE", OBJECTION_SIZE: "SIZE" } as const)[s.topic as "OBJECTION_PRICE"];
      const persona = personaFor(s.topic, s.requirements.purpose);
      const facts = decideFacts(s.requirements, s.plan, results, ranked, {
        intro: topicNotes(s.topic, s.hints, shown.length > 0 ? shown : s.previous, s.webResult?.status === "SUCCESS" ? s.webResult.data : undefined),
        ...(objection ? { objection } : {}),
        answeredOnly: !s.research && s.topic !== "SEARCH",
        persona,
      });
      // Agentic path: the persona calls tools and writes the reply; anything that fails the checks falls back below.
      let agentic: Awaited<ReturnType<typeof runAgentReply>> | undefined;
      if (deps.agent && ["SHORTLIST", "NO_MATCHES", "NEED_DETAILS", "ANSWERED"].includes(facts.outcome)) {
        const budget = Math.max(1, Date.parse(s.ctx.deadline) - Date.now() - 1000);
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<{ ok: false; reason: string }>((resolve) => {
          timer = setTimeout(() => resolve({ ok: false, reason: "agent timed out" }), budget);
        });
        agentic = await Promise.race([
          runAgentReply({ agent: deps.agent, web: deps.web, persona, question: s.question, requirements: s.requirements, facts, ranked, previous: s.previous, hints: s.hints, maxSteps: 5 }),
          timeout,
        ]);
        clearTimeout(timer);
      }
      if (agentic?.ok) {
        await deps.record({
          agent: "consultant",
          status: "SUCCESS",
          durationMs: Date.now() - started,
          summary: { outcome: facts.outcome, topic: s.topic, persona: persona.name, agentic: true, toolsUsed: agentic.toolsUsed },
        });
        const cited = facts.outcome === "SHORTLIST" ? facts.shortlist.map((l) => l.id) : [];
        return { reply: { text: `${personaLabel(persona)}\n${agentic.text}`, citedListingIds: cited, outcome: facts.outcome } };
      }
      const reply = await consultantAgent(deps.llm, facts);
      await deps.record({
        agent: "consultant",
        status: "SUCCESS",
        durationMs: Date.now() - started,
        summary: { outcome: facts.outcome, topic: s.topic, grounded: reply.grounded, cited: reply.citedListingIds, ...(agentic && !agentic.ok ? { agentFellBack: agentic.reason } : {}) },
      });
      // The buyer always sees who is talking, and that it is an AI.
      return { reply: { text: `${personaLabel(persona)}\n${reply.text}`, citedListingIds: reply.citedListingIds, outcome: facts.outcome } };
    })
    .addEdge(START, "supervisor")
    .addConditionalEdges("supervisor", (s) => (s.topic === "MARKET_OPINION" && !deps.agent ? ["web"] : s.plan.length > 0 ? s.plan : ["consultant"]), [
      "web",
      "inventory",
      "geo",
      "market",
      "consultant",
    ])
    .addEdge("inventory", "rank")
    .addEdge("geo", "rank")
    .addEdge("market", "rank")
    .addEdge("web", "consultant")
    .addEdge("rank", "consultant")
    .addEdge("consultant", END)
    .compile();
}
