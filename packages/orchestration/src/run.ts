import type { ResearchDeps } from "@estateswarm/agents";
import type { AgentContext, RunJob } from "@estateswarm/contracts";
import {
  appendRunEvent,
  claimRun,
  finishRun,
  getRequirements,
  insertAgentTask,
  insertAssistantMessage,
  insertRecommendations,
  lockOpportunity,
  withTenant,
  type Pool,
  type PoolClient,
} from "@estateswarm/db";
import type { LlmProvider } from "@estateswarm/tools";
import { buildRunGraph } from "./graph.js";

export interface RunDeps extends ResearchDeps {
  pool: Pool;
  llm: LlmProvider;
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
    const { latest, requirements } = await tx(async (db) => ({
      latest: (await lockOpportunity(db, tenantId, run.opportunityId)).requirementsVersion,
      requirements: await getRequirements(db, tenantId, run.opportunityId, run.requirementsVersion),
    }));
    // The buyer already changed their requirements again: a newer run will answer.
    if (latest !== run.requirementsVersion) {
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
    const final = await graph.invoke({ ctx, requirements }, { recursionLimit: 10 });

    // Publish, but only if the requirements did not change while we were working.
    // The row lock makes "check version" and "write results" one atomic step.
    return await tx(async (db) => {
      const { requirementsVersion } = await lockOpportunity(db, tenantId, run.opportunityId);
      if (requirementsVersion !== run.requirementsVersion) {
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
