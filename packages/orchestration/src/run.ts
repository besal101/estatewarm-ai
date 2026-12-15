import { classifyTopic, parseFinanceHints, type ResearchDeps } from "@estateswarm/agents";
import type { AgentContext, RunJob } from "@estateswarm/contracts";
import {
  appendRunEvent,
  claimRun,
  finishRun,
  getMessageText,
  getPreviousCompletedRun,
  getRequirements,
  listRecommendedListings,
  insertAgentTask,
  insertAssistantMessage,
  insertRecommendations,
  lockOpportunity,
  withTenant,
  type Pool,
  type PoolClient,
} from "@estateswarm/db";
import type { ChatAgentProvider, LlmProvider, WebResearchProvider } from "@estateswarm/tools";
import { buildRunGraph } from "./graph.js";

export interface RunDeps extends ResearchDeps {
  pool: Pool;
  llm: LlmProvider;
  web: WebResearchProvider;
  agent?: ChatAgentProvider | undefined;
  config: { TASK_TIMEOUT_MS: number; RUN_DEADLINE_MS: number };
}

export type RunResult = "COMPLETED" | "FAILED" | "SUPERSEDED" | "SKIPPED";

// Step 2 of a turn, called by the worker. Safe to call more than once for the same run.
export async function executeRun(deps: RunDeps, { tenantId, runId }: RunJob): Promise<RunResult> {
  const tx = <T>(fn: (db: PoolClient) => Promise<T>) => withTenant(deps.pool, tenantId, fn);

  const run = await tx(async (db) => {
    const claimed = await claimRun(db, tenantId, runId);
    if (claimed) await appendRunEvent(db, tenantId, runId, "run.started", { attempt: claimed.attempts });
    return claimed;
  });
  if (!run) return "SKIPPED"; // already finished, out of attempts, or not this tenant's

  try {
    const { latest, paused, requirements, text, previousRun, previous } = await tx(async (db) => {
      const locked = await lockOpportunity(db, tenantId, run.opportunityId);
      const previousRun = await getPreviousCompletedRun(db, tenantId, run.opportunityId, runId);
      const shown = previousRun ? await listRecommendedListings(db, tenantId, previousRun.id) : [];
      return {
        latest: locked.requirementsVersion,
        paused: locked.aiPaused,
        requirements: await getRequirements(db, tenantId, run.opportunityId, run.requirementsVersion),
        text: await getMessageText(db, tenantId, run.triggerMessageId),
        previousRun,
        // Only listings that are still available are worth talking about.
        previous: shown.filter((r) => r.listing.status === "AVAILABLE").slice(0, 3).map((r) => ({ title: r.listing.title, priceFils: r.listing.priceFils, bedrooms: r.listing.bedrooms, areaSqft: r.listing.areaSqft, distanceMeters: r.listing.distanceMeters })),
      };
    });
    const topic = classifyTopic(text);
    // Search again unless the buyer only asked a mortgage/market question and nothing about their needs changed.
    // An opinion question is answered from the web alone, never with a listing search.
    const research = topic !== "MARKET_OPINION" && (topic === "SEARCH" || topic.startsWith("OBJECTION") || !previousRun || run.requirementsVersion > previousRun.requirementsVersion);
    // The buyer already changed their requirements again (a newer run will answer),
    // or a broker took over the conversation (the AI stays silent).
    if (latest !== run.requirementsVersion || paused) {
      await tx((db) => supersede(db, tenantId, runId));
      return "SUPERSEDED";
    }

    const ctx: AgentContext = {
      tenantId,
      opportunityId: run.opportunityId,
      runId,
      requirementsVersion: run.requirementsVersion,
      deadline: new Date(Date.now() + deps.config.RUN_DEADLINE_MS).toISOString(),
    };
    const graph = buildRunGraph({
      ...deps,
      taskTimeoutMs: deps.config.TASK_TIMEOUT_MS,
      record: (task) =>
        tx(async (db) => {
          await insertAgentTask(db, tenantId, { ...task, runId, attempt: run.attempts });
          await appendRunEvent(db, tenantId, runId, task.status === "FAILED" ? "task.failed" : "task.completed", {
            agent: task.agent,
            status: task.status,
            errorCode: task.errorCode,
            durationMs: task.durationMs,
          });
        }),
      taskStarted: (agent) => tx((db) => appendRunEvent(db, tenantId, runId, "task.started", { agent })),
    });
    const final = await graph.invoke({ ctx, requirements, question: text, topic, hints: parseFinanceHints(text), research, previous }, { recursionLimit: 10 });

    // Publish, but only if the requirements did not change while we were working.
    // The row lock makes "check version" and "write results" one atomic step.
    return await tx(async (db) => {
      const { requirementsVersion, aiPaused } = await lockOpportunity(db, tenantId, run.opportunityId);
      if (requirementsVersion !== run.requirementsVersion || aiPaused) {
        await supersede(db, tenantId, runId);
        return "SUPERSEDED";
      }
      const ranked = final.ranked ?? [];
      await insertRecommendations(
        db,
        tenantId,
        runId,
        ranked.map((r) => ({
          listingId: r.listing.id,
          score: r.score,
          coverage: r.coverage,
          evidence: { components: r.components, evidence: r.evidence, distanceMeters: r.listing.distanceMeters },
        })),
      );
      if (ranked.length > 0) await appendRunEvent(db, tenantId, runId, "shortlist.ready", { count: ranked.length });
      await insertAssistantMessage(db, tenantId, run.conversationId, runId, final.reply.text);
      await appendRunEvent(db, tenantId, runId, "response.ready");
      await finishRun(db, tenantId, runId, "COMPLETED", { outcome: final.reply.outcome });
      await appendRunEvent(db, tenantId, runId, "run.completed", { status: "COMPLETED", outcome: final.reply.outcome });
      return "COMPLETED";
    });
  } catch (error) {
    console.error(`Run ${runId} failed:`, error instanceof Error ? error.message : error);
    await tx(async (db) => {
      await finishRun(db, tenantId, runId, "FAILED", { error: "RUN_ERROR" });
      await appendRunEvent(db, tenantId, runId, "run.failed", { error: "RUN_ERROR" });
    });
    return "FAILED";
  }
}

// A newer requirements version exists, so this run's results would be stale. Save nothing.
async function supersede(db: PoolClient, tenantId: string, runId: string) {
  await finishRun(db, tenantId, runId, "SUPERSEDED");
  await appendRunEvent(db, tenantId, runId, "run.completed", { status: "SUPERSEDED" });
}
