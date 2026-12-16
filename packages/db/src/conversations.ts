import { RequirementsDraftSchema, type RequirementsDraft } from "@estateswarm/contracts";
import type { PoolClient } from "pg";

// Conversations, messages, opportunities and requirement versions.
// Every function takes a client from withTenant() plus the tenantId, and filters by it.

export async function createConversation(
  db: PoolClient,
  tenantId: string,
  customerId: string,
): Promise<{ conversationId: string; opportunityId: string }> {
  const opp = await db.query<{ id: string }>(
    "INSERT INTO opportunities (tenant_id, customer_id) VALUES ($1, $2) RETURNING id",
    [tenantId, customerId],
  );
  const opportunityId = opp.rows[0]!.id;
  const conv = await db.query<{ id: string }>(
    "INSERT INTO conversations (tenant_id, customer_id, opportunity_id) VALUES ($1, $2, $3) RETURNING id",
    [tenantId, customerId, opportunityId],
  );
  return { conversationId: conv.rows[0]!.id, opportunityId };
}

export async function getConversation(db: PoolClient, tenantId: string, conversationId: string) {
  const { rows } = await db.query<{ id: string; opportunity_id: string; customer_id: string }>(
    "SELECT id, opportunity_id, customer_id FROM conversations WHERE tenant_id = $1 AND id = $2",
    [tenantId, conversationId],
  );
  const row = rows[0];
  return row ? { id: row.id, opportunityId: row.opportunity_id, customerId: row.customer_id } : null;
}

// Locks the opportunity row until the transaction ends. Two turns for the same deal
// therefore run one after the other, never interleaved.
export async function lockOpportunity(db: PoolClient, tenantId: string, opportunityId: string) {
  const { rows } = await db.query<{ requirements_version: number; ai_paused: boolean }>(
    "SELECT requirements_version, ai_paused FROM opportunities WHERE tenant_id = $1 AND id = $2 FOR UPDATE",
    [tenantId, opportunityId],
  );
  if (!rows[0]) throw new Error("Opportunity not found");
  return { requirementsVersion: rows[0].requirements_version, aiPaused: rows[0].ai_paused };
}

const EMPTY_REQUIREMENTS: RequirementsDraft = { currency: "AED", mandatoryPreferences: [], version: 0 };

export async function getRequirements(
  db: PoolClient,
  tenantId: string,
  opportunityId: string,
  version: number,
): Promise<RequirementsDraft> {
  if (version === 0) return EMPTY_REQUIREMENTS;
  const { rows } = await db.query<{ requirements: unknown }>(
    "SELECT requirements FROM customer_preferences WHERE tenant_id = $1 AND opportunity_id = $2 AND version = $3",
    [tenantId, opportunityId, version],
  );
  if (!rows[0]) throw new Error(`Requirements version ${version} not found`);
  return RequirementsDraftSchema.parse(rows[0].requirements); // stored JSON is re-validated on the way out
}

// Stores a new requirements version and makes it the opportunity's current one.
export async function saveRequirements(db: PoolClient, tenantId: string, opportunityId: string, requirements: RequirementsDraft) {
  await db.query(
    "INSERT INTO customer_preferences (tenant_id, opportunity_id, version, requirements) VALUES ($1, $2, $3, $4)",
    [tenantId, opportunityId, requirements.version, requirements],
  );
  await db.query("UPDATE opportunities SET requirements_version = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2", [
    tenantId,
    opportunityId,
    requirements.version,
  ]);
}

export async function findMessageByIdempotencyKey(db: PoolClient, tenantId: string, conversationId: string, key: string) {
  const { rows } = await db.query<{ message_id: string; run_id: string }>(
    `SELECT m.id AS message_id, r.id AS run_id
     FROM messages m JOIN workflow_runs r ON r.trigger_message_id = m.id AND r.tenant_id = m.tenant_id
     WHERE m.tenant_id = $1 AND m.conversation_id = $2 AND m.idempotency_key = $3`,
    [tenantId, conversationId, key],
  );
  const row = rows[0];
  return row ? { messageId: row.message_id, runId: row.run_id } : null;
}

export async function insertUserMessage(
  db: PoolClient,
  tenantId: string,
  conversationId: string,
  content: string,
  idempotencyKey: string,
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO messages (tenant_id, conversation_id, role, content, idempotency_key)
     VALUES ($1, $2, 'USER', $3, $4) RETURNING id`,
    [tenantId, conversationId, content, idempotencyKey],
  );
  return rows[0]!.id;
}

// ON CONFLICT: a retried run never writes a second reply.
export async function insertAssistantMessage(db: PoolClient, tenantId: string, conversationId: string, runId: string, content: string) {
  await db.query(
    `INSERT INTO messages (tenant_id, conversation_id, role, content, run_id)
     VALUES ($1, $2, 'ASSISTANT', $3, $4)
     ON CONFLICT (run_id) WHERE role = 'ASSISTANT' DO NOTHING`,
    [tenantId, conversationId, content, runId],
  );
}

export async function listMessages(db: PoolClient, tenantId: string, conversationId: string) {
  const { rows } = await db.query<{ id: string; role: "USER" | "ASSISTANT" | "BROKER"; content: string; run_id: string | null; created_at: Date }>(
    `SELECT id, role, content, run_id, created_at FROM messages
     WHERE tenant_id = $1 AND conversation_id = $2 ORDER BY created_at, id`,
    [tenantId, conversationId],
  );
  return rows.map((r) => ({ id: r.id, role: r.role, content: r.content, runId: r.run_id, createdAt: r.created_at.toISOString() }));
}

// ---- Read models for the API (M3) ----

// The user id of the customer who owns the conversation (null if the customer has no login),
// or undefined when the conversation does not exist in this tenant.
export async function getConversationOwner(db: PoolClient, tenantId: string, conversationId: string) {
  const { rows } = await db.query<{ user_id: string | null }>(
    `SELECT cu.user_id FROM conversations c
     JOIN customers cu ON cu.id = c.customer_id AND cu.tenant_id = c.tenant_id
     WHERE c.tenant_id = $1 AND c.id = $2`,
    [tenantId, conversationId],
  );
  return rows[0] ? rows[0].user_id : undefined;
}

export async function findCustomerByUser(db: PoolClient, tenantId: string, userId: string): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>("SELECT id FROM customers WHERE tenant_id = $1 AND user_id = $2", [tenantId, userId]);
  return rows[0]?.id ?? null;
}

// All conversations in the tenant, or only those of one customer login. Most recently active first.
export async function listConversations(db: PoolClient, tenantId: string, customerUserId?: string) {
  const { rows } = await db.query(
    `SELECT c.id, c.opportunity_id, cu.display_name, c.created_at,
            (SELECT max(m.created_at) FROM messages m WHERE m.conversation_id = c.id) AS last_message_at
     FROM conversations c JOIN customers cu ON cu.id = c.customer_id AND cu.tenant_id = c.tenant_id
     WHERE c.tenant_id = $1 AND ($2::uuid IS NULL OR cu.user_id = $2)
     ORDER BY COALESCE((SELECT max(m.created_at) FROM messages m WHERE m.conversation_id = c.id), c.created_at) DESC`,
    [tenantId, customerUserId ?? null],
  );
  return rows.map((r) => ({
    id: r.id as string,
    opportunityId: r.opportunity_id as string,
    customerName: r.display_name as string,
    createdAt: (r.created_at as Date).toISOString(),
    lastMessageAt: r.last_message_at ? (r.last_message_at as Date).toISOString() : null,
  }));
}

// Current requirements, the newest run, and the newest COMPLETED run (whose shortlist the UI shows).
export async function getConversationState(db: PoolClient, tenantId: string, conversationId: string) {
  const conversation = await getConversation(db, tenantId, conversationId);
  if (!conversation) return null;
  const { rows } = await db.query<{ requirements_version: number; ai_paused: boolean }>(
    "SELECT requirements_version, ai_paused FROM opportunities WHERE tenant_id = $1 AND id = $2",
    [tenantId, conversation.opportunityId],
  );
  const requirements = await getRequirements(db, tenantId, conversation.opportunityId, rows[0]!.requirements_version);
  const latestRun = async (onlyCompleted: boolean) =>
    (
      await db.query<{ id: string; status: string }>(
        `SELECT id, status FROM workflow_runs
         WHERE tenant_id = $1 AND conversation_id = $2 AND ($3 = false OR (status = 'COMPLETED' AND outcome IS DISTINCT FROM 'ANSWERED'))
         ORDER BY created_at DESC LIMIT 1`,
        [tenantId, conversationId, onlyCompleted],
      )
    ).rows[0] ?? null;
  const [latest, completed] = [await latestRun(false), await latestRun(true)];
  return {
    id: conversation.id,
    opportunityId: conversation.opportunityId,
    requirements,
    brokerActive: rows[0]!.ai_paused, // a broker took over: automatic replies are paused
    latestRun: latest,
    latestCompletedRunId: completed?.id ?? null,
  };
}

// One snapshot per speech update, including the ownership and broker takeover checks.
// The preview doesn't need message history or previous run IDs.
export async function getVoiceContext(db: PoolClient, tenantId: string, conversationId: string, userId: string) {
  const { rows } = await db.query<{
    opportunity_id: string;
    ai_paused: boolean;
    requirements_version: number;
    requirements: unknown;
  }>(
    `SELECT o.id AS opportunity_id, o.ai_paused, o.requirements_version, p.requirements
       FROM conversations c
       JOIN customers u ON u.tenant_id = c.tenant_id AND u.id = c.customer_id
       JOIN opportunities o ON o.tenant_id = c.tenant_id AND o.id = c.opportunity_id
       LEFT JOIN customer_preferences p
         ON p.tenant_id = o.tenant_id AND p.opportunity_id = o.id AND p.version = o.requirements_version
      WHERE c.tenant_id = $1 AND c.id = $2 AND u.user_id = $3`,
    [tenantId, conversationId, userId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    opportunityId: row.opportunity_id,
    brokerActive: row.ai_paused,
    requirements: row.requirements_version === 0 ? EMPTY_REQUIREMENTS : RequirementsDraftSchema.parse(row.requirements),
  };
}

// Read only the latest voice turn and the worker’s current ranking. Neither free-form text nor
// rich client-supplied context may reach the speech endpoint.
export async function getVoiceReply(db: PoolClient, tenantId: string, conversationId: string, runId: string) {
  const { rows } = await db.query<{ content: string | null; lead: string | null; price: string | null; follow_up: boolean }>(
    `SELECT m.content, t.summary->>'spokenListingId' AS lead, t.summary->>'spokenPrice' AS price, t.summary->>'followUp' = 'true' AS follow_up
       FROM workflow_runs r
       LEFT JOIN agent_tasks t ON t.tenant_id = r.tenant_id AND t.run_id = r.id AND t.agent='rank'
         AND t.status='SUCCESS' AND t.attempt=r.attempts
       LEFT JOIN messages m ON r.status='COMPLETED' AND m.run_id = r.id AND m.tenant_id = r.tenant_id AND m.conversation_id = r.conversation_id AND m.role = 'ASSISTANT'
       JOIN opportunities o ON o.id = r.opportunity_id AND o.tenant_id = r.tenant_id
      WHERE r.tenant_id = $1 AND r.conversation_id = $2 AND r.id = $3 AND r.status IN ('QUEUED','RUNNING','COMPLETED')
        AND NOT o.ai_paused AND r.requirements_version = o.requirements_version
        AND EXISTS (SELECT 1 FROM agent_tasks t WHERE t.tenant_id = r.tenant_id AND t.run_id = r.id
                    AND t.agent = 'requirements' AND t.summary->>'source' = 'voice')
        AND NOT EXISTS (SELECT 1 FROM workflow_runs n WHERE n.tenant_id = r.tenant_id
                        AND n.conversation_id = r.conversation_id AND n.created_at > r.created_at)`,
    [tenantId, conversationId, runId],
  );
  return rows[0];
}
