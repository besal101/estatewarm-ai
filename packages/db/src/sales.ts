import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";

// M5 sales workflow: viewings, approvals, consent, follow-ups, broker takeover.
// Rules live here, in code. Every function takes a client from withTenant() and filters by tenantId.
// Mutations lock the opportunity row first, so two requests for the same deal run one after the other.

export type DomainErrorCode = "NOT_FOUND" | "CONFLICT" | "INVALID";
export class DomainError extends Error {
  constructor(
    readonly code: DomainErrorCode,
    message: string,
  ) {
    super(message);
  }
}

// Same content => same hash, whatever the key order. Approvals bind to this hash.
export function hashPayload(payload: Record<string, unknown>): string {
  const canonical = JSON.stringify(Object.entries(payload).sort(([a], [b]) => a.localeCompare(b)));
  return createHash("sha256").update(canonical).digest("hex");
}

export async function audit(
  db: PoolClient,
  tenantId: string,
  actorUserId: string | null,
  action: string,
  entity: string,
  entityId: string,
  metadata: Record<string, unknown> = {},
) {
  await db.query(
    "INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity, entity_id, metadata) VALUES ($1, $2, $3, $4, $5, $6)",
    [tenantId, actorUserId, action, entity, entityId, metadata],
  );
}

export async function lock(db: PoolClient, tenantId: string, opportunityId: string) {
  const { rows } = await db.query<{ stage: string; ai_paused: boolean; customer_id: string }>(
    "SELECT stage, ai_paused, customer_id FROM opportunities WHERE tenant_id = $1 AND id = $2 FOR UPDATE",
    [tenantId, opportunityId],
  );
  if (!rows[0]) throw new DomainError("NOT_FOUND", "Opportunity not found");
  return rows[0];
}

// The backend, not the LLM, decides which stage changes are allowed.
async function advanceStage(db: PoolClient, tenantId: string, opportunityId: string, from: string[], to: string) {
  await db.query(
    "UPDATE opportunities SET stage = $4, updated_at = now() WHERE tenant_id = $1 AND id = $2 AND stage = ANY($3)",
    [tenantId, opportunityId, from, to],
  );
}

const isAvailable = async (db: PoolClient, tenantId: string, listingId: string) =>
  (await db.query("SELECT 1 FROM listings WHERE tenant_id = $1 AND id = $2 AND status = 'AVAILABLE'", [tenantId, listingId]))
    .rowCount === 1;

export interface Viewing {
  id: string;
  opportunityId: string;
  listingId: string;
  status: string;
  slots: string[];
  confirmedSlot: string | null;
  cancelReason: string | null;
  approvalId?: string | undefined;
  duplicate?: boolean | undefined;
}

const viewingOf = (r: Record<string, unknown>): Viewing => ({
  id: r.id as string,
  opportunityId: r.opportunity_id as string,
  listingId: r.listing_id as string,
  status: r.status as string,
  slots: r.slots as string[],
  confirmedSlot: r.confirmed_slot ? (r.confirmed_slot as Date).toISOString() : null,
  cancelReason: r.cancel_reason as string | null,
});

// The customer asks to see a listing. Needs a broker's approval before slots are offered.
// Replaying the same key, or asking again while a viewing is live, returns the existing one.
export async function requestViewing(
  db: PoolClient,
  tenantId: string,
  input: { opportunityId: string; listingId: string; userId: string; idempotencyKey: string; now?: Date },
): Promise<Viewing> {
  const { opportunityId, listingId, userId, idempotencyKey } = input;
  await lock(db, tenantId, opportunityId);

  const existing = await db.query(
    `SELECT * FROM viewings WHERE tenant_id = $1 AND opportunity_id = $2
       AND (idempotency_key = $3 OR (listing_id = $4 AND status IN ('REQUESTED', 'PROPOSED', 'CONFIRMED')))
     ORDER BY created_at LIMIT 1`,
    [tenantId, opportunityId, idempotencyKey, listingId],
  );
  if (existing.rows[0]) return { ...viewingOf(existing.rows[0]), duplicate: true };

  if (!(await isAvailable(db, tenantId, listingId))) throw new DomainError("CONFLICT", "LISTING_UNAVAILABLE");

  const viewing = viewingOf(
    (
      await db.query(
        `INSERT INTO viewings (tenant_id, opportunity_id, listing_id, idempotency_key)
         VALUES ($1, $2, $3, $4) RETURNING *`,
        [tenantId, opportunityId, listingId, idempotencyKey],
      )
    ).rows[0],
  );
  const payload = { action: "VIEWING", opportunityId, listingId, viewingId: viewing.id };
  const expires = new Date((input.now ?? new Date()).getTime() + 48 * 3600_000);
  const approval = await db.query<{ id: string }>(
    `INSERT INTO approval_requests (tenant_id, opportunity_id, kind, payload, payload_hash, expires_at)
     VALUES ($1, $2, 'VIEWING', $3, $4, $5) RETURNING id`,
    [tenantId, opportunityId, payload, hashPayload(payload), expires],
  );
  await advanceStage(db, tenantId, opportunityId, ["NEW", "QUALIFIED", "RESEARCHING", "SHORTLISTED"], "VIEWING_PROPOSED");
  await audit(db, tenantId, userId, "viewing.requested", "viewing", viewing.id, { listingId });
  return { ...viewing, approvalId: approval.rows[0]!.id };
}

// A broker approves (and offers slots) or rejects. Decided once: repeating the same decision is
// a no-op, the opposite decision is a conflict. The decision binds to the stored payload hash.
export async function decideApproval(
  db: PoolClient,
  tenantId: string,
  approvalId: string,
  input: { userId: string; decision: "APPROVE" | "REJECT"; slots?: string[]; now?: Date },
): Promise<{ status: string; viewing?: Viewing | null; duplicate: boolean }> {
  const now = input.now ?? new Date();
  const found = await db.query<{ opportunity_id: string }>(
    "SELECT opportunity_id FROM approval_requests WHERE tenant_id = $1 AND id = $2",
    [tenantId, approvalId],
  );
  if (!found.rows[0]) throw new DomainError("NOT_FOUND", "Approval not found");
  await lock(db, tenantId, found.rows[0].opportunity_id);

  const { rows } = await db.query(
    "SELECT * FROM approval_requests WHERE tenant_id = $1 AND id = $2 FOR UPDATE",
    [tenantId, approvalId],
  );
  const a = rows[0]!;
  const payload = a.payload as { viewingId: string; listingId: string; opportunityId: string };
  const wanted = input.decision === "APPROVE" ? "APPROVED" : "REJECTED";

  if (a.status !== "PENDING") {
    if (a.status === wanted) return { status: a.status, viewing: await getViewing(db, tenantId, payload.viewingId), duplicate: true };
    throw new DomainError("CONFLICT", `APPROVAL_${a.status}`);
  }
  if (a.expires_at <= now) {
    await db.query("UPDATE approval_requests SET status = 'EXPIRED' WHERE id = $1", [approvalId]);
    await db.query("UPDATE viewings SET status = 'CANCELLED', cancel_reason = 'APPROVAL_EXPIRED', updated_at = now() WHERE tenant_id = $1 AND id = $2", [tenantId, payload.viewingId]);
    // Returned, not thrown: a throw would roll back the EXPIRED status we just saved.
    return { status: "EXPIRED", viewing: await getViewing(db, tenantId, payload.viewingId), duplicate: false };
  }
  // The approved action must be exactly what was requested.
  if (hashPayload(payload) !== a.payload_hash) throw new DomainError("CONFLICT", "APPROVAL_PAYLOAD_CHANGED");

  let viewingStatus = "REJECTED";
  let cancelReason: string | null = null;
  let slots: string[] = [];
  if (input.decision === "APPROVE") {
    const dates = (input.slots ?? []).map((s) => new Date(s));
    if (dates.length === 0 || dates.length > 5 || dates.some((d) => Number.isNaN(+d) || +d <= +now)) {
      throw new DomainError("INVALID", "Offer 1-5 future slots");
    }
    slots = dates.map((d) => d.toISOString());
    if (await isAvailable(db, tenantId, payload.listingId)) viewingStatus = "PROPOSED";
    else [viewingStatus, cancelReason] = ["CANCELLED", "LISTING_UNAVAILABLE"];
  }
  await db.query(
    "UPDATE viewings SET status = $3, slots = $4, cancel_reason = $5, updated_at = now() WHERE tenant_id = $1 AND id = $2",
    [tenantId, payload.viewingId, viewingStatus, JSON.stringify(slots), cancelReason],
  );
  const status = viewingStatus === "CANCELLED" ? "REJECTED" : wanted;
  await db.query(
    "UPDATE approval_requests SET status = $2, decided_by = $3, decided_at = now() WHERE id = $1",
    [approvalId, status, input.userId],
  );
  await audit(db, tenantId, input.userId, `approval.${status.toLowerCase()}`, "approval", approvalId, { viewingId: payload.viewingId, cancelReason });
  return { status, viewing: await getViewing(db, tenantId, payload.viewingId), duplicate: false };
}

// The customer picks one of the offered slots. Availability is re-checked first.
export async function confirmViewing(
  db: PoolClient,
  tenantId: string,
  viewingId: string,
  input: { userId: string; slot: string },
): Promise<Viewing & { duplicate: boolean }> {
  const v = await getViewing(db, tenantId, viewingId);
  if (!v) throw new DomainError("NOT_FOUND", "Viewing not found");
  await lock(db, tenantId, v.opportunityId);
  const current = (await getViewing(db, tenantId, viewingId))!;
  const slot = new Date(input.slot);
  if (Number.isNaN(+slot)) throw new DomainError("INVALID", "Invalid slot");

  if (current.status === "CONFIRMED") {
    if (current.confirmedSlot === slot.toISOString()) return { ...current, duplicate: true };
    throw new DomainError("CONFLICT", "VIEWING_ALREADY_CONFIRMED");
  }
  if (current.status !== "PROPOSED") throw new DomainError("CONFLICT", `VIEWING_${current.status}`);
  if (!current.slots.includes(slot.toISOString())) throw new DomainError("INVALID", "Slot was not offered");

  if (!(await isAvailable(db, tenantId, current.listingId))) {
    await db.query("UPDATE viewings SET status = 'CANCELLED', cancel_reason = 'LISTING_UNAVAILABLE', updated_at = now() WHERE tenant_id = $1 AND id = $2", [tenantId, viewingId]);
    await audit(db, tenantId, input.userId, "viewing.cancelled", "viewing", viewingId, { reason: "LISTING_UNAVAILABLE" });
    // Returned, not thrown, so the cancellation is saved. The caller reports the conflict.
    return { ...(await getViewing(db, tenantId, viewingId))!, duplicate: false };
  }
  await db.query("UPDATE viewings SET status = 'CONFIRMED', confirmed_slot = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2", [tenantId, viewingId, slot]);
  await advanceStage(db, tenantId, current.opportunityId, ["VIEWING_PROPOSED"], "VIEWING_CONFIRMED");
  await audit(db, tenantId, input.userId, "viewing.confirmed", "viewing", viewingId, { slot: slot.toISOString() });
  return { ...(await getViewing(db, tenantId, viewingId))!, duplicate: false };
}

export async function getViewing(db: PoolClient, tenantId: string, viewingId: string): Promise<Viewing | null> {
  const { rows } = await db.query("SELECT * FROM viewings WHERE tenant_id = $1 AND id = $2", [tenantId, viewingId]);
  return rows[0] ? viewingOf(rows[0]) : null;
}

export async function listViewings(db: PoolClient, tenantId: string, opportunityId: string): Promise<Viewing[]> {
  const { rows } = await db.query("SELECT * FROM viewings WHERE tenant_id = $1 AND opportunity_id = $2 ORDER BY created_at", [tenantId, opportunityId]);
  return rows.map(viewingOf);
}

export async function listPendingApprovals(db: PoolClient, tenantId: string) {
  const { rows } = await db.query(
    "SELECT id, opportunity_id, kind, payload, expires_at, created_at FROM approval_requests WHERE tenant_id = $1 AND status = 'PENDING' ORDER BY created_at",
    [tenantId],
  );
  return rows.map((r) => ({
    id: r.id as string,
    opportunityId: r.opportunity_id as string,
    kind: r.kind as string,
    payload: r.payload as Record<string, unknown>,
    expiresAt: (r.expires_at as Date).toISOString(),
  }));
}

// The user id of the customer who owns the opportunity (undefined: no such opportunity in this tenant).
export async function getOpportunityOwner(db: PoolClient, tenantId: string, opportunityId: string) {
  const { rows } = await db.query<{ user_id: string | null }>(
    `SELECT cu.user_id FROM opportunities o JOIN customers cu ON cu.id = o.customer_id AND cu.tenant_id = o.tenant_id
     WHERE o.tenant_id = $1 AND o.id = $2`,
    [tenantId, opportunityId],
  );
  return rows[0] ? rows[0].user_id : undefined;
}

export async function getViewingOwner(db: PoolClient, tenantId: string, viewingId: string) {
  const v = await getViewing(db, tenantId, viewingId);
  return v ? { viewing: v, ownerUserId: await getOpportunityOwner(db, tenantId, v.opportunityId) } : null;
}

// ---- Consent and follow-ups ----

export async function setConsent(
  db: PoolClient,
  tenantId: string,
  input: { customerId: string; userId: string; channel: "CHAT"; granted: boolean },
) {
  await db.query(
    `INSERT INTO customer_consents (tenant_id, customer_id, channel, granted_at, revoked_at)
     VALUES ($1, $2, $3, CASE WHEN $4 THEN now() END, CASE WHEN $4 THEN NULL ELSE now() END)
     ON CONFLICT (tenant_id, customer_id, channel, purpose) DO UPDATE
       SET granted_at = CASE WHEN $4 THEN now() ELSE customer_consents.granted_at END,
           revoked_at = CASE WHEN $4 THEN NULL ELSE now() END`,
    [tenantId, input.customerId, input.channel, input.granted],
  );
  if (!input.granted) {
    // Opt-out: anything already queued for this customer is cancelled right now.
    await db.query(
      `UPDATE follow_up_tasks SET status = 'CANCELLED', reason = 'OPT_OUT'
       WHERE tenant_id = $1 AND status = 'PENDING' AND channel = $2
         AND opportunity_id IN (SELECT id FROM opportunities WHERE tenant_id = $1 AND customer_id = $3)`,
      [tenantId, input.channel, input.customerId],
    );
  }
  await audit(db, tenantId, input.userId, input.granted ? "consent.granted" : "consent.revoked", "customer", input.customerId, { channel: input.channel });
}

export async function createFollowUp(
  db: PoolClient,
  tenantId: string,
  input: { opportunityId: string; userId: string; text: string; dueAt: Date },
): Promise<string> {
  await lock(db, tenantId, input.opportunityId);
  const conv = await db.query<{ id: string }>("SELECT id FROM conversations WHERE tenant_id = $1 AND opportunity_id = $2", [tenantId, input.opportunityId]);
  if (!conv.rows[0]) throw new DomainError("NOT_FOUND", "Conversation not found");
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO follow_up_tasks (tenant_id, opportunity_id, conversation_id, channel, text, due_at, created_by)
     VALUES ($1, $2, $3, 'CHAT', $4, $5, $6) RETURNING id`,
    [tenantId, input.opportunityId, conv.rows[0].id, input.text, input.dueAt, input.userId],
  );
  await audit(db, tenantId, input.userId, "followup.created", "follow_up", rows[0]!.id);
  return rows[0]!.id;
}

const INACTIVE_STAGES = ["ON_HOLD", "CLOSED_WON", "CLOSED_LOST"];

// Sends one due follow-up IF it is still allowed at send time: consent, opt-out, deal status,
// no broker takeover, at most one per 24 hours. "Send" = a chat message (no live channels).
// The task row is locked, so running this twice (two workers, a retry) sends at most once.
export async function processFollowUp(db: PoolClient, tenantId: string, taskId: string, now = new Date()): Promise<"SENT" | "BLOCKED" | "SKIPPED"> {
  const { rows } = await db.query(
    "SELECT * FROM follow_up_tasks WHERE tenant_id = $1 AND id = $2 AND status = 'PENDING' AND due_at <= $3 FOR UPDATE SKIP LOCKED",
    [tenantId, taskId, now],
  );
  const task = rows[0];
  if (!task) return "SKIPPED";

  const opp = await lock(db, tenantId, task.opportunity_id);
  const consent = await db.query(
    `SELECT 1 FROM customer_consents WHERE tenant_id = $1 AND customer_id = $2 AND channel = $3 AND purpose = 'FOLLOW_UP'
       AND granted_at IS NOT NULL AND revoked_at IS NULL`,
    [tenantId, opp.customer_id, task.channel],
  );
  const recent = await db.query(
    "SELECT 1 FROM follow_up_tasks WHERE tenant_id = $1 AND opportunity_id = $2 AND status = 'SENT' AND sent_at > $3",
    [tenantId, task.opportunity_id, new Date(now.getTime() - 24 * 3600_000)],
  );
  const reason = consent.rowCount === 0 ? "NO_CONSENT"
    : INACTIVE_STAGES.includes(opp.stage) ? "DEAL_NOT_ACTIVE"
    : opp.ai_paused ? "BROKER_TAKEOVER"
    : recent.rowCount ? "FREQUENCY_LIMIT"
    : null;

  if (reason) {
    await db.query("UPDATE follow_up_tasks SET status = 'BLOCKED', reason = $2 WHERE id = $1", [taskId, reason]);
    await audit(db, tenantId, null, "followup.blocked", "follow_up", taskId, { reason });
    return "BLOCKED";
  }
  await db.query("INSERT INTO messages (tenant_id, conversation_id, role, content) VALUES ($1, $2, 'ASSISTANT', $3)", [tenantId, task.conversation_id, task.text]);
  await db.query("UPDATE follow_up_tasks SET status = 'SENT', sent_at = $2 WHERE id = $1", [taskId, now]);
  await audit(db, tenantId, null, "followup.sent", "follow_up", taskId, { channel: task.channel });
  return "SENT";
}

// Across tenants (runs as the table owner, like the run sweep); each task is then handled inside its own tenant.
export async function listDueFollowUps(pool: Pool, now = new Date()) {
  const { rows } = await pool.query("SELECT tenant_id, id FROM follow_up_tasks WHERE status = 'PENDING' AND due_at <= $1 ORDER BY due_at LIMIT 100", [now]);
  return rows.map((r) => ({ tenantId: r.tenant_id, taskId: r.id }));
}

// ---- Broker takeover ----

export async function setTakeover(db: PoolClient, tenantId: string, input: { opportunityId: string; userId: string; takeover: boolean }) {
  await lock(db, tenantId, input.opportunityId);
  await db.query(
    "UPDATE opportunities SET ai_paused = $3, broker_id = CASE WHEN $3 THEN $4 ELSE broker_id END, updated_at = now() WHERE tenant_id = $1 AND id = $2",
    [tenantId, input.opportunityId, input.takeover, input.userId],
  );
  await audit(db, tenantId, input.userId, input.takeover ? "takeover.started" : "takeover.released", "opportunity", input.opportunityId);
}

// A broker writes in the chat. Only while the AI is paused; a retried key writes once.
export async function insertBrokerMessage(
  db: PoolClient,
  tenantId: string,
  input: { opportunityId: string; userId: string; text: string; idempotencyKey: string },
): Promise<{ duplicate: boolean }> {
  const opp = await lock(db, tenantId, input.opportunityId);
  if (!opp.ai_paused) throw new DomainError("CONFLICT", "TAKE_OVER_FIRST");
  const conv = await db.query<{ id: string }>("SELECT id FROM conversations WHERE tenant_id = $1 AND opportunity_id = $2", [tenantId, input.opportunityId]);
  if (!conv.rows[0]) throw new DomainError("NOT_FOUND", "Conversation not found");
  const res = await db.query(
    `INSERT INTO messages (tenant_id, conversation_id, role, content, idempotency_key, author_id)
     VALUES ($1, $2, 'BROKER', $3, $4, $5) ON CONFLICT (conversation_id, idempotency_key) DO NOTHING`,
    [tenantId, conv.rows[0].id, input.text, input.idempotencyKey, input.userId],
  );
  return { duplicate: res.rowCount === 0 };
}

export async function hasConsent(db: PoolClient, tenantId: string, customerId: string, channel: "CHAT"): Promise<boolean> {
  const { rowCount } = await db.query(
    `SELECT 1 FROM customer_consents WHERE tenant_id = $1 AND customer_id = $2 AND channel = $3 AND purpose = 'FOLLOW_UP'
       AND granted_at IS NOT NULL AND revoked_at IS NULL`,
    [tenantId, customerId, channel],
  );
  return rowCount === 1;
}
