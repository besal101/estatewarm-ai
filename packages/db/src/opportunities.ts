import type { PoolClient } from "pg";
import { listAgentTasks, toRunSummary } from "./runs.js";

// Read models for the broker dashboard.

export async function listOpportunities(db: PoolClient, tenantId: string) {
  const { rows } = await db.query(
    `SELECT o.id, o.stage, o.requirements_version, o.updated_at, cu.display_name,
            cp.requirements, c.id AS conversation_id, lr.status AS run_status, lr.outcome AS run_outcome
     FROM opportunities o
     JOIN customers cu ON cu.id = o.customer_id AND cu.tenant_id = o.tenant_id
     LEFT JOIN conversations c ON c.opportunity_id = o.id AND c.tenant_id = o.tenant_id
     LEFT JOIN customer_preferences cp ON cp.opportunity_id = o.id AND cp.version = o.requirements_version
     LEFT JOIN LATERAL (
       SELECT status, outcome FROM workflow_runs w WHERE w.opportunity_id = o.id ORDER BY created_at DESC LIMIT 1
     ) lr ON true
     WHERE o.tenant_id = $1
     ORDER BY o.updated_at DESC
     LIMIT 200`,
    [tenantId],
  );
  return rows.map((r) => ({
    id: r.id as string,
    stage: r.stage as string,
    customerName: r.display_name as string,
    conversationId: r.conversation_id as string | null,
    requirements: (r.requirements ?? null) as Record<string, unknown> | null,
    lastRun: r.run_status ? { status: r.run_status as string, outcome: r.run_outcome as string | null } : null,
    updatedAt: (r.updated_at as Date).toISOString(),
  }));
}

// One opportunity with everything a broker needs to review it: requirement history, runs and agent traces.
export async function getOpportunityDetail(db: PoolClient, tenantId: string, opportunityId: string) {
  const base = await db.query(
    `SELECT o.id, o.stage, o.ai_paused, o.requirements_version, cu.display_name, c.id AS conversation_id
     FROM opportunities o
     JOIN customers cu ON cu.id = o.customer_id AND cu.tenant_id = o.tenant_id
     LEFT JOIN conversations c ON c.opportunity_id = o.id AND c.tenant_id = o.tenant_id
     WHERE o.tenant_id = $1 AND o.id = $2`,
    [tenantId, opportunityId],
  );
  const o = base.rows[0];
  if (!o) return null;

  const history = await db.query(
    "SELECT version, requirements, created_at FROM customer_preferences WHERE tenant_id = $1 AND opportunity_id = $2 ORDER BY version DESC",
    [tenantId, opportunityId],
  );
  const runRows = await db.query(
    `SELECT id, conversation_id, opportunity_id, status, outcome, error, requirements_version, attempts, created_at, finished_at
     FROM workflow_runs WHERE tenant_id = $1 AND opportunity_id = $2 ORDER BY created_at DESC LIMIT 50`,
    [tenantId, opportunityId],
  );
  const runs = runRows.rows.map(toRunSummary);
  const tasks = await listAgentTasks(db, tenantId, runs.map((r) => r.id));

  return {
    id: o.id as string,
    stage: o.stage as string,
    aiPaused: o.ai_paused as boolean,
    customerName: o.display_name as string,
    conversationId: o.conversation_id as string | null,
    requirementsHistory: history.rows.map((h) => ({
      version: h.version as number,
      requirements: h.requirements as Record<string, unknown>,
      createdAt: (h.created_at as Date).toISOString(),
    })),
    runs: runs.map((run) => ({ ...run, tasks: tasks.filter((t) => t.runId === run.id) })),
  };
}
