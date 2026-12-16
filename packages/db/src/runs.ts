import type { RunOutcome } from "@estateswarm/contracts";
import type { Pool, PoolClient } from "pg";

export type RunStatus = "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "SUPERSEDED";
export const MAX_RUN_ATTEMPTS = 3;

export interface RunRow {
  id: string;
  opportunityId: string;
  conversationId: string;
  requirementsVersion: number;
  triggerMessageId: string;
  status: RunStatus;
  attempts: number;
}

export async function createRun(
  db: PoolClient,
  tenantId: string,
  run: { opportunityId: string; conversationId: string; triggerMessageId: string; requirementsVersion: number },
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO workflow_runs (tenant_id, opportunity_id, conversation_id, trigger_message_id, requirements_version)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [tenantId, run.opportunityId, run.conversationId, run.triggerMessageId, run.requirementsVersion],
  );
  return rows[0]!.id;
}

export async function newerTurnExists(db:PoolClient, tenantId:string, runId:string) {
  const result = await db.query(
    `SELECT 1 FROM workflow_runs r JOIN workflow_runs n
       ON n.tenant_id=r.tenant_id AND n.conversation_id=r.conversation_id AND n.created_at>r.created_at
       WHERE r.tenant_id=$1 AND r.id=$2 LIMIT 1`,[tenantId,runId]);
  return Boolean(result.rowCount);
}

// Marks a run RUNNING and returns it, or returns null if it is finished or out of attempts.
// RUNNING runs can be claimed again: that is how a run resumes after a worker crash.
export async function claimRun(db: PoolClient, tenantId: string, runId: string): Promise<RunRow | null> {
  const { rows } = await db.query(
    `UPDATE workflow_runs SET status = 'RUNNING', attempts = attempts + 1, started_at = now()
     WHERE tenant_id = $1 AND id = $2 AND status IN ('QUEUED', 'RUNNING') AND attempts < $3
     RETURNING id, opportunity_id, conversation_id, trigger_message_id, requirements_version, status, attempts`,
    [tenantId, runId, MAX_RUN_ATTEMPTS],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    opportunityId: r.opportunity_id,
    conversationId: r.conversation_id,
    requirementsVersion: r.requirements_version,
    triggerMessageId: r.trigger_message_id,
    status: r.status,
    attempts: r.attempts,
  };
}

export async function finishRun(
  db: PoolClient,
  tenantId: string,
  runId: string,
  status: "COMPLETED" | "FAILED" | "SUPERSEDED",
  details: { outcome?: RunOutcome; error?: string } = {},
) {
  await db.query(
    `UPDATE workflow_runs SET status = $3, outcome = $4, error = $5, finished_at = now()
     WHERE tenant_id = $1 AND id = $2`,
    [tenantId, runId, status, details.outcome ?? null, details.error ?? null],
  );
}

export async function getRun(db: PoolClient, tenantId: string, runId: string) {
  const { rows } = await db.query(
    `SELECT id, conversation_id, opportunity_id, status, outcome, error, requirements_version, attempts, created_at, finished_at
     FROM workflow_runs WHERE tenant_id = $1 AND id = $2`,
    [tenantId, runId],
  );
  return rows[0] ? toRunSummary(rows[0]) : null;
}

export function toRunSummary(r: Record<string, unknown>) {
  return {
    id: r.id as string,
    conversationId: r.conversation_id as string,
    opportunityId: r.opportunity_id as string,
    status: r.status as RunStatus,
    outcome: r.outcome as RunOutcome | null,
    error: r.error as string | null,
    requirementsVersion: r.requirements_version as number,
    attempts: r.attempts as number,
    createdAt: (r.created_at as Date).toISOString(),
    finishedAt: r.finished_at ? (r.finished_at as Date).toISOString() : null,
  };
}

export async function insertAgentTask(
  db: PoolClient,
  tenantId: string,
  task: {
    runId: string;
    agent: string;
    status: "SUCCESS" | "PARTIAL" | "FAILED";
    attempt: number;
    durationMs: number;
    errorCode?: string | undefined;
    summary: Record<string, unknown>;
  },
) {
  await db.query(
    `INSERT INTO agent_tasks (tenant_id, run_id, agent, status, attempt, duration_ms, error_code, summary)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [tenantId, task.runId, task.agent, task.status, task.attempt, task.durationMs, task.errorCode ?? null, task.summary],
  );
}

export async function insertRecommendations(
  db: PoolClient,
  tenantId: string,
  runId: string,
  items: { listingId: string; score: number; coverage: number; evidence: unknown }[],
) {
  if (!items.length) return;
  await db.query(
    `INSERT INTO recommendations (tenant_id, run_id, listing_id, rank, score, coverage, evidence)
     SELECT $1,$2,(item->>'listingId')::uuid,ord::integer,(item->>'score')::numeric,
       (item->>'coverage')::numeric,item->'evidence'
     FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS input(item,ord)
     ON CONFLICT (run_id, listing_id) DO NOTHING`,
    [tenantId,runId,JSON.stringify(items)],
  );
}

// System task for worker start-up, across ALL tenants: runs that were never finished
// (enqueue was lost, or a worker died mid-run). Uses the pool directly, as the table owner,
// because there is no single tenant here. Do not call this from request handlers.
export async function listUnfinishedRuns(pool: Pool): Promise<{ tenantId: string; runId: string }[]> {
  const { rows } = await pool.query<{ tenant_id: string; id: string }>(
    "SELECT tenant_id, id FROM workflow_runs WHERE status IN ('QUEUED', 'RUNNING') AND attempts < $1 ORDER BY created_at",
    [MAX_RUN_ATTEMPTS],
  );
  return rows.map((r) => ({ tenantId: r.tenant_id, runId: r.id }));
}

// ---- Progress events (M3) ----

export const RUN_EVENT_TYPES = [
  "run.started",
  "task.started",
  "task.completed",
  "task.failed",
  "shortlist.ready",
  "response.ready",
  "run.completed",
  "run.failed",
] as const;
export type RunEventType = (typeof RUN_EVENT_TYPES)[number];

export interface RunEvent {
  sequence: number;
  runId: string;
  type: RunEventType;
  payload: Record<string, unknown>;
  timestamp: string;
}

// Must run inside a transaction (withTenant). Locking the run row makes concurrent events
// take turns, so sequence numbers are consecutive and become visible in order.
// NO KEY UPDATE, not UPDATE: inserting a row that references the run (agent_tasks, run_events)
// takes a KEY SHARE lock on it, and FOR UPDATE would conflict with that and deadlock
// when parallel agents save their results at the same moment.
export async function appendRunEvent(
  db: PoolClient,
  tenantId: string,
  runId: string,
  type: RunEventType,
  payload: Record<string, unknown> = {},
) {
  await db.query("SELECT 1 FROM workflow_runs WHERE tenant_id = $1 AND id = $2 FOR NO KEY UPDATE", [tenantId, runId]);
  await db.query(
    `INSERT INTO run_events (tenant_id, run_id, sequence, type, payload)
     SELECT $1, $2, COALESCE(MAX(sequence), 0) + 1, $3, $4 FROM run_events WHERE run_id = $2`,
    [tenantId, runId, type, payload],
  );
}

export async function listRunEvents(db: PoolClient, tenantId: string, runId: string, afterSequence: number): Promise<RunEvent[]> {
  const { rows } = await db.query(
    `SELECT sequence, run_id, type, payload, created_at FROM run_events
     WHERE tenant_id = $1 AND run_id = $2 AND sequence > $3 ORDER BY sequence`,
    [tenantId, runId, afterSequence],
  );
  return rows.map((r) => ({ sequence: r.sequence, runId: r.run_id, type: r.type, payload: r.payload, timestamp: r.created_at.toISOString() }));
}

export async function listAgentTasks(db: PoolClient, tenantId: string, runIds: string[]) {
  const { rows } = await db.query(
    `SELECT run_id, agent, status, attempt, duration_ms, error_code, summary, created_at FROM agent_tasks
     WHERE tenant_id = $1 AND run_id = ANY($2::uuid[]) ORDER BY created_at`,
    [tenantId, runIds],
  );
  return rows.map((r) => ({
    runId: r.run_id as string,
    agent: r.agent as string,
    status: r.status as string,
    attempt: r.attempt as number,
    durationMs: r.duration_ms as number,
    errorCode: r.error_code as string | null,
    summary: r.summary as Record<string, unknown>,
    createdAt: (r.created_at as Date).toISOString(),
  }));
}

export async function getMessageText(db: PoolClient, tenantId: string, messageId: string): Promise<string> {
  const { rows } = await db.query<{ content: string }>("SELECT content FROM messages WHERE tenant_id = $1 AND id = $2", [tenantId, messageId]);
  return rows[0]?.content ?? "";
}

// The newest earlier COMPLETED run of the deal: what the buyer was last shown, and under which requirements.
export async function getPreviousCompletedRun(db: PoolClient, tenantId: string, opportunityId: string, runId: string) {
  const { rows } = await db.query<{ id: string; requirements_version: number }>(
    `SELECT p.id, p.requirements_version FROM workflow_runs p
     WHERE p.tenant_id = $1 AND p.opportunity_id = $2 AND p.status = 'COMPLETED' AND p.outcome IS DISTINCT FROM 'ANSWERED' AND p.id <> $3
       AND p.created_at < (SELECT created_at FROM workflow_runs WHERE tenant_id = $1 AND id = $3)
     ORDER BY p.created_at DESC LIMIT 1`,
    [tenantId, opportunityId, runId],
  );
  return rows[0] ? { id: rows[0].id, requirementsVersion: rows[0].requirements_version } : null;
}
