import { classifyTopic, mergeRequirements, updateRequirements } from "@estateswarm/agents";
import { RequirementsPatchSchema, type RequirementsPatch } from "@estateswarm/contracts";
import {
  createConversation,
  createRun,
  findMessageByIdempotencyKey,
  getConversation,
  getRequirements,
  insertAgentTask,
  insertUserMessage,
  lockOpportunity,
  saveRequirements,
  withTenant,
  type Pool,
} from "@estateswarm/db";
import type { LlmProvider } from "@estateswarm/tools";
import { z } from "zod";

export class NotFoundError extends Error {}

export interface TurnDeps {
  pool: Pool;
  llm: LlmProvider;
  config: { DEFAULT_RADIUS_METERS: number };
}

export function startConversation(pool: Pool, tenantId: string, customerId: string) {
  return withTenant(pool, tenantId, (db) => createConversation(db, tenantId, customerId));
}

// A turn is either a chat message (`text`) or an edit from the preferences form (`patch`).
const TurnInputSchema = z
  .object({
    tenantId: z.uuid(),
    conversationId: z.uuid(),
    idempotencyKey: z.string().min(1).max(200),
    text: z.string().trim().min(1).max(2000).optional(),
    patch: RequirementsPatchSchema.optional(),
  })
  .refine((t) => (t.text === undefined) !== (t.patch === undefined), { message: "Send either text or patch" });

const aed = (fils: number) => `AED ${(fils / 100).toLocaleString("en-US")}`;

// "Updated preferences: max budget AED 1,500,000, bedrooms 2". Stored as the buyer's message.
export function describePatch(p: RequirementsPatch): string {
  const parts = [
    p.location !== undefined && `location ${p.location}`,
    p.minBudgetFils !== undefined && `min budget ${aed(p.minBudgetFils)}`,
    p.maxBudgetFils !== undefined && `max budget ${aed(p.maxBudgetFils)}`,
    p.radiusMeters !== undefined && `radius ${p.radiusMeters / 1000} km`,
    p.bedrooms !== undefined && `bedrooms ${p.bedrooms}`,
    p.purpose !== undefined && `purpose ${p.purpose.toLowerCase()}`,
    p.paymentMethod !== undefined && `payment ${p.paymentMethod.toLowerCase()}`,
  ].filter(Boolean);
  return `Updated preferences: ${parts.join(", ") || "no changes"}`;
}

// Step 1 of a turn, called when a buyer message arrives. In ONE transaction:
//   save the message, update requirements (new version only if they changed), create a QUEUED run.
// The caller then enqueues the run. If that enqueue is lost, the worker finds the QUEUED run at
// start-up, so the run row itself acts as the "outbox".
// Sending the same idempotencyKey again returns the first run and changes nothing.
export async function startTurn(deps: TurnDeps, input: z.input<typeof TurnInputSchema>) {
  const { tenantId, conversationId, text, patch, idempotencyKey } = TurnInputSchema.parse(input);

  return withTenant(deps.pool, tenantId, async (db) => {
    const conversation = await getConversation(db, tenantId, conversationId);
    if (!conversation) throw new NotFoundError("Conversation not found");

    // Lock first, then check for a duplicate: two identical requests at once then queue up
    // here, and the second one sees the first one's message.
    const { requirementsVersion } = await lockOpportunity(db, tenantId, conversation.opportunityId);
    const existing = await findMessageByIdempotencyKey(db, tenantId, conversationId, idempotencyKey);
    if (existing) return { ...existing, duplicate: true };

    const started = Date.now();
    const current = await getRequirements(db, tenantId, conversation.opportunityId, requirementsVersion);
    const radius = deps.config.DEFAULT_RADIUS_METERS;
    const { requirements, changed } = patch
      ? mergeRequirements(current, patch, radius) // form edit: structured already, no LLM needed
      : classifyTopic(text!) === "LISTING_QUESTION"
        ? { requirements: current, changed: false } // "is the 1,050,000 studio a good fit?" is a question, not a new budget
        : await updateRequirements(deps.llm, current, text!, radius);
    if (changed) await saveRequirements(db, tenantId, conversation.opportunityId, requirements);

    const content = patch ? describePatch(patch) : text!;
    const messageId = await insertUserMessage(db, tenantId, conversationId, content, idempotencyKey);
    const runId = await createRun(db, tenantId, {
      opportunityId: conversation.opportunityId,
      conversationId,
      triggerMessageId: messageId,
      requirementsVersion: requirements.version,
    });
    await insertAgentTask(db, tenantId, {
      runId,
      agent: "requirements",
      status: "SUCCESS",
      attempt: 1,
      durationMs: Date.now() - started,
      summary: { changed, version: requirements.version, source: patch ? "form" : "message" },
    });
    return { messageId, runId, duplicate: false };
  });
}
