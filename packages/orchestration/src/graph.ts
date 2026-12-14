import { consultantAgent, decideFacts, geoAgent, inventoryAgent, marketAgent, planTasks, rankListings, runTask } from "@estateswarm/agents";
import type { RankedListing, ResearchDeps, ResearchTask, TaskResult } from "@estateswarm/agents";
import { RequirementsSchema, type AgentContext, type Listing, type RequirementsDraft, type RunOutcome } from "@estateswarm/contracts";
import type { Comparable, ConsultantReply, LlmProvider, ResolvedLocation } from "@estateswarm/tools";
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
  plan: Annotation<ResearchTask[]>,
  inventoryResult: Annotation<TaskResult<Listing[]>>,
  geoResult: Annotation<TaskResult<{ location: ResolvedLocation; listings: Listing[] }>>,
  marketResult: Annotation<TaskResult<Comparable[]>>,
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
      const plan = await planTasks(deps.llm, s.requirements);
      await deps.record({ agent: "supervisor", status: "SUCCESS", durationMs: Date.now() - started, summary: { plan } });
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
      const r = await runTask(s.ctx, "market", timeoutFor(s.ctx), () => marketAgent(deps, full(s)));
      await record(r, { comparables: r.data?.length ?? 0 });
      return { marketResult: r };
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
      return { ranked };
    })
    .addNode("consultant", async (s) => {
      await deps.taskStarted("consultant");
      const started = Date.now();
      const ran: (TaskResult | undefined)[] = [s.inventoryResult, s.geoResult, s.marketResult];
      const results = ran.filter((r) => r !== undefined);
      const facts = decideFacts(s.requirements, s.plan, results, s.ranked ?? []);
      const reply = await consultantAgent(deps.llm, facts);
      await deps.record({
        agent: "consultant",
        status: "SUCCESS",
        durationMs: Date.now() - started,
        summary: { outcome: facts.outcome, grounded: reply.grounded, cited: reply.citedListingIds },
      });
      return { reply: { text: reply.text, citedListingIds: reply.citedListingIds, outcome: facts.outcome } };
    })
    .addEdge(START, "supervisor")
    .addConditionalEdges("supervisor", (s) => (s.plan.length > 0 ? s.plan : ["consultant"]), [
      "inventory",
      "geo",
      "market",
      "consultant",
    ])
    .addEdge("inventory", "rank")
    .addEdge("geo", "rank")
    .addEdge("market", "rank")
    .addEdge("rank", "consultant")
    .addEdge("consultant", END)
    .compile();
}
