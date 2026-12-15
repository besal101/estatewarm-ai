import type { Pool, PoolClient } from "pg";
import { audit, DomainError, hashPayload, lock } from "./sales.js";

// M6: negotiation, offers, documentation, verified closing, durable timers.
// The backend decides what may happen next, never the LLM. Nothing here contacts a seller, a registry
// or a bank: "submitted" records that a human broker did it, "closed" needs trusted transfer evidence.
// Every mutation locks the opportunity row first, so concurrent or replayed requests run one at a time.

// ---- Stage machine (docs/architecture.md "Deal lifecycle") ----

const FORWARD: Record<string, string[]> = {
  NEW: ["QUALIFIED", "RESEARCHING", "SHORTLISTED", "VIEWING_PROPOSED"],
  QUALIFIED: ["RESEARCHING", "SHORTLISTED", "VIEWING_PROPOSED"],
  RESEARCHING: ["SHORTLISTED", "VIEWING_PROPOSED"],
  SHORTLISTED: ["RESEARCHING", "VIEWING_PROPOSED"],
  VIEWING_PROPOSED: ["VIEWING_CONFIRMED", "RESEARCHING"],
  VIEWING_CONFIRMED: ["VIEWED", "RESEARCHING"],
  VIEWED: ["NEGOTIATING", "RESEARCHING"],
  NEGOTIATING: ["OFFER_PENDING_APPROVAL", "RESEARCHING"],
  OFFER_PENDING_APPROVAL: ["OFFER_SUBMITTED", "NEGOTIATING"], // back to negotiating: rejected, changed or expired
  OFFER_SUBMITTED: ["OFFER_ACCEPTED", "NEGOTIATING"], // a rejected offer returns to negotiation
  OFFER_ACCEPTED: ["DOCUMENTATION"],
  DOCUMENTATION: ["TRANSFER_PENDING"],
  TRANSFER_PENDING: ["CLOSED_WON"],
};
// Any open stage may be put on hold or lost; CLOSED_* are final.
export const canTransition = (from: string, to: string): boolean =>
  to === "ON_HOLD" || to === "CLOSED_LOST" ? FORWARD[from] !== undefined : (FORWARD[from] ?? []).includes(to);

async function stageOf(db: PoolClient, tenantId: string, opportunityId: string): Promise<string> {
  const { rows } = await db.query<{ stage: string }>("SELECT stage FROM opportunities WHERE tenant_id = $1 AND id = $2", [tenantId, opportunityId]);
  if (!rows[0]) throw new DomainError("NOT_FOUND", "Opportunity not found");
  return rows[0].stage;
}

// Moves the deal if the move is allowed; same stage again is a no-op (safe to replay).
export async function transition(db: PoolClient, tenantId: string, opportunityId: string, to: string, actor: string | null) {
  const from = await stageOf(db, tenantId, opportunityId);
  if (from === to) return;
  if (!canTransition(from, to)) throw new DomainError("CONFLICT", `INVALID_TRANSITION ${from} -> ${to}`);
  await db.query("UPDATE opportunities SET stage = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2", [tenantId, opportunityId, to]);
  await audit(db, tenantId, actor, "stage.changed", "opportunity", opportunityId, { from, to });
}

// Only moves if the deal is in one of `from`; otherwise leaves it. For cleanup paths (expiry, invalidation).
async function transitionIf(db: PoolClient, tenantId: string, opportunityId: string, from: string[], to: string) {
  if (from.includes(await stageOf(db, tenantId, opportunityId))) await transition(db, tenantId, opportunityId, to, null);
}

export async function setHold(db: PoolClient, tenantId: string, input: { opportunityId: string; userId: string; hold: boolean }) {
  await lock(db, tenantId, input.opportunityId);
  const stage = await stageOf(db, tenantId, input.opportunityId);
  if (input.hold) {
    if (stage === "ON_HOLD") return;
    await transition(db, tenantId, input.opportunityId, "ON_HOLD", input.userId);
    await db.query("UPDATE opportunities SET stage_before_hold = $3 WHERE tenant_id = $1 AND id = $2", [tenantId, input.opportunityId, stage]);
  } else {
    if (stage !== "ON_HOLD") return;
    const { rows } = await db.query<{ stage_before_hold: string }>("SELECT stage_before_hold FROM opportunities WHERE tenant_id = $1 AND id = $2", [tenantId, input.opportunityId]);
    await db.query("UPDATE opportunities SET stage = $3, stage_before_hold = NULL, updated_at = now() WHERE tenant_id = $1 AND id = $2", [tenantId, input.opportunityId, rows[0]!.stage_before_hold]);
    await audit(db, tenantId, input.userId, "stage.changed", "opportunity", input.opportunityId, { from: "ON_HOLD", to: rows[0]!.stage_before_hold });
  }
}

export async function markLost(db: PoolClient, tenantId: string, input: { opportunityId: string; userId: string }) {
  await lock(db, tenantId, input.opportunityId);
  await transition(db, tenantId, input.opportunityId, "CLOSED_LOST", input.userId);
}

// ---- Viewings finished ----

export async function completeViewing(db: PoolClient, tenantId: string, input: { viewingId: string; userId: string }) {
  const found = await db.query<{ opportunity_id: string }>("SELECT opportunity_id FROM viewings WHERE tenant_id = $1 AND id = $2", [tenantId, input.viewingId]);
  if (!found.rows[0]) throw new DomainError("NOT_FOUND", "Viewing not found");
  await lock(db, tenantId, found.rows[0].opportunity_id);
  const { rows } = await db.query<{ status: string }>("SELECT status FROM viewings WHERE tenant_id = $1 AND id = $2 FOR UPDATE", [tenantId, input.viewingId]);
  if (rows[0]!.status === "COMPLETED") return { duplicate: true };
  if (rows[0]!.status !== "CONFIRMED") throw new DomainError("CONFLICT", `VIEWING_${rows[0]!.status}`);
  await db.query("UPDATE viewings SET status = 'COMPLETED', updated_at = now() WHERE tenant_id = $1 AND id = $2", [tenantId, input.viewingId]);
  await transitionIf(db, tenantId, found.rows[0].opportunity_id, ["VIEWING_CONFIRMED"], "VIEWED");
  await audit(db, tenantId, input.userId, "viewing.completed", "viewing", input.viewingId);
  return { duplicate: false };
}

// ---- Offers ----

export interface Offer {
  id: string;
  opportunityId: string;
  listingId: string;
  customerId: string;
  amountFils: number;
  expiresAt: string;
  status: string;
  approvalId: string | null;
  createdBy: string;
  duplicate?: boolean | undefined;
}

const offerOf = (r: Record<string, unknown>): Offer => ({
  id: r.id as string,
  opportunityId: r.opportunity_id as string,
  listingId: r.listing_id as string,
  customerId: r.customer_id as string,
  amountFils: Number(r.amount_fils),
  expiresAt: (r.expires_at as Date).toISOString(),
  status: r.status as string,
  approvalId: (r.approval_id as string | null) ?? null,
  createdBy: r.created_by as string,
});

// The exact action a broker approves. Approval binds to the hash of THIS object, built from the offer's
// current values: amount, property, customer, expiry. Change any of them and the approval no longer matches.
export const offerPayload = (o: Offer) => ({
  action: "OFFER",
  offerId: o.id,
  opportunityId: o.opportunityId,
  listingId: o.listingId,
  customerId: o.customerId,
  amountFils: o.amountFils,
  expiresAt: o.expiresAt,
});

async function loadOffer(db: PoolClient, tenantId: string, offerId: string): Promise<Offer> {
  const { rows } = await db.query("SELECT * FROM offers WHERE tenant_id = $1 AND id = $2", [tenantId, offerId]);
  if (!rows[0]) throw new DomainError("NOT_FOUND", "Offer not found");
  return offerOf(rows[0]);
}

// Locks the deal that owns the offer, then re-reads the offer (it may have changed while we waited).
async function lockOffer(db: PoolClient, tenantId: string, offerId: string): Promise<Offer> {
  const first = await loadOffer(db, tenantId, offerId);
  await lock(db, tenantId, first.opportunityId);
  return loadOffer(db, tenantId, offerId);
}

const isAvailable = async (db: PoolClient, tenantId: string, listingId: string) =>
  (await db.query("SELECT 1 FROM listings WHERE tenant_id = $1 AND id = $2 AND status = 'AVAILABLE'", [tenantId, listingId])).rowCount === 1;

const MAX_OFFER_DAYS = 30;

// Negotiation: a broker drafts an offer for a listing the buyer has viewed. Draft only; nothing is sent.
export async function draftOffer(
  db: PoolClient,
  tenantId: string,
  input: { opportunityId: string; listingId: string; amountFils: number; expiresAt: Date; userId: string; idempotencyKey: string; now?: Date },
): Promise<Offer> {
  const now = input.now ?? new Date();
  const opp = await lock(db, tenantId, input.opportunityId);
  const replay = await db.query("SELECT * FROM offers WHERE opportunity_id = $1 AND idempotency_key = $2", [input.opportunityId, input.idempotencyKey]);
  if (replay.rows[0]) return { ...offerOf(replay.rows[0]), duplicate: true };

  if (!Number.isSafeInteger(input.amountFils) || input.amountFils <= 0) throw new DomainError("INVALID", "Amount must be a positive whole number of fils");
  if (+input.expiresAt <= +now || +input.expiresAt > +now + MAX_OFFER_DAYS * 86_400_000) throw new DomainError("INVALID", `Expiry must be within ${MAX_OFFER_DAYS} days from now`);
  if (!["VIEWED", "NEGOTIATING"].includes(opp.stage)) throw new DomainError("CONFLICT", `NOT_READY_FOR_OFFER ${opp.stage}`);
  const viewed = await db.query("SELECT 1 FROM viewings WHERE tenant_id = $1 AND opportunity_id = $2 AND listing_id = $3 AND status = 'COMPLETED'", [tenantId, input.opportunityId, input.listingId]);
  if (viewed.rowCount === 0) throw new DomainError("CONFLICT", "LISTING_NOT_VIEWED");
  if (!(await isAvailable(db, tenantId, input.listingId))) throw new DomainError("CONFLICT", "LISTING_UNAVAILABLE");
  const open = await db.query("SELECT 1 FROM offers WHERE opportunity_id = $1 AND listing_id = $2 AND status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SUBMITTED')", [input.opportunityId, input.listingId]);
  if (open.rowCount) throw new DomainError("CONFLICT", "OFFER_ALREADY_OPEN");

  const { rows } = await db.query(
    `INSERT INTO offers (tenant_id, opportunity_id, listing_id, customer_id, amount_fils, expires_at, created_by, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [tenantId, input.opportunityId, input.listingId, opp.customer_id, input.amountFils, input.expiresAt, input.userId, input.idempotencyKey],
  );
  await transitionIf(db, tenantId, input.opportunityId, ["VIEWED"], "NEGOTIATING");
  await audit(db, tenantId, input.userId, "offer.drafted", "offer", rows[0].id, { amountFils: input.amountFils });
  return offerOf(rows[0]);
}

// Changing an offer after approval was requested cancels that approval: it must be requested again.
export async function amendOffer(
  db: PoolClient,
  tenantId: string,
  input: { offerId: string; userId: string; amountFils?: number | undefined; expiresAt?: Date | undefined; now?: Date },
): Promise<Offer> {
  const now = input.now ?? new Date();
  const offer = await lockOffer(db, tenantId, input.offerId);
  if (!["DRAFT", "PENDING_APPROVAL", "APPROVED"].includes(offer.status)) throw new DomainError("CONFLICT", `OFFER_${offer.status}`);
  const amount = input.amountFils ?? offer.amountFils;
  const expires = input.expiresAt ?? new Date(offer.expiresAt);
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new DomainError("INVALID", "Amount must be a positive whole number of fils");
  if (+expires <= +now || +expires > +now + MAX_OFFER_DAYS * 86_400_000) throw new DomainError("INVALID", `Expiry must be within ${MAX_OFFER_DAYS} days from now`);

  if (offer.approvalId) {
    await db.query("UPDATE approval_requests SET status = 'INVALIDATED' WHERE tenant_id = $1 AND id = $2 AND status IN ('PENDING', 'APPROVED')", [tenantId, offer.approvalId]);
    await db.query("UPDATE deal_timers SET status = 'DONE', processed_at = now() WHERE kind = 'OFFER_EXPIRY' AND ref_id = $1", [offer.id]);
    await transitionIf(db, tenantId, offer.opportunityId, ["OFFER_PENDING_APPROVAL"], "NEGOTIATING");
  }
  const { rows } = await db.query(
    "UPDATE offers SET amount_fils = $3, expires_at = $4, status = 'DRAFT', approval_id = NULL, updated_at = now() WHERE tenant_id = $1 AND id = $2 RETURNING *",
    [tenantId, input.offerId, amount, expires],
  );
  await audit(db, tenantId, input.userId, "offer.amended", "offer", input.offerId, { amountFils: amount, invalidatedApproval: offer.approvalId !== null });
  return offerOf(rows[0]);
}

export async function requestOfferApproval(db: PoolClient, tenantId: string, input: { offerId: string; userId: string; now?: Date }) {
  const now = input.now ?? new Date();
  const offer = await lockOffer(db, tenantId, input.offerId);
  if (offer.status === "PENDING_APPROVAL" && offer.approvalId) return { offer, approvalId: offer.approvalId, duplicate: true };
  if (offer.status !== "DRAFT") throw new DomainError("CONFLICT", `OFFER_${offer.status}`);
  if (+new Date(offer.expiresAt) <= +now) throw new DomainError("CONFLICT", "OFFER_EXPIRED");
  if (!(await isAvailable(db, tenantId, offer.listingId))) throw new DomainError("CONFLICT", "LISTING_UNAVAILABLE");

  const payload = offerPayload(offer);
  const approval = await db.query<{ id: string }>(
    `INSERT INTO approval_requests (tenant_id, opportunity_id, kind, payload, payload_hash, expires_at)
     VALUES ($1, $2, 'OFFER', $3, $4, $5) RETURNING id`,
    [tenantId, offer.opportunityId, payload, hashPayload(payload), offer.expiresAt],
  );
  const approvalId = approval.rows[0]!.id;
  await db.query("UPDATE offers SET status = 'PENDING_APPROVAL', approval_id = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2", [tenantId, offer.id, approvalId]);
  // Durable timer: the offer lapses at its expiry even if nobody touches it (and even across restarts).
  await db.query(
    "INSERT INTO deal_timers (tenant_id, opportunity_id, kind, ref_id, due_at) VALUES ($1, $2, 'OFFER_EXPIRY', $3, $4) ON CONFLICT (kind, ref_id) DO UPDATE SET due_at = $4, status = 'PENDING', processed_at = NULL",
    [tenantId, offer.opportunityId, offer.id, offer.expiresAt],
  );
  await transition(db, tenantId, offer.opportunityId, "OFFER_PENDING_APPROVAL", input.userId);
  await audit(db, tenantId, input.userId, "offer.approval_requested", "offer", offer.id, { approvalId });
  return { offer: await loadOffer(db, tenantId, offer.id), approvalId, duplicate: false };
}

export async function getApprovalKind(db: PoolClient, tenantId: string, approvalId: string): Promise<string | null> {
  const { rows } = await db.query<{ kind: string }>("SELECT kind FROM approval_requests WHERE tenant_id = $1 AND id = $2", [tenantId, approvalId]);
  return rows[0]?.kind ?? null;
}

// A second person approves or rejects. The approval is valid only for the exact offer that was requested.
export async function decideOfferApproval(
  db: PoolClient,
  tenantId: string,
  approvalId: string,
  input: { userId: string; decision: "APPROVE" | "REJECT"; now?: Date },
): Promise<{ status: string; offer: Offer; reason?: string; duplicate: boolean }> {
  const now = input.now ?? new Date();
  const found = await db.query<{ opportunity_id: string; payload: { offerId: string } }>("SELECT opportunity_id, payload FROM approval_requests WHERE tenant_id = $1 AND id = $2 AND kind = 'OFFER'", [tenantId, approvalId]);
  if (!found.rows[0]) throw new DomainError("NOT_FOUND", "Approval not found");
  const offer = await lockOffer(db, tenantId, found.rows[0].payload.offerId);
  const a = (await db.query("SELECT * FROM approval_requests WHERE tenant_id = $1 AND id = $2 FOR UPDATE", [tenantId, approvalId])).rows[0]!;
  const wanted = input.decision === "APPROVE" ? "APPROVED" : "REJECTED";

  if (a.status !== "PENDING") {
    if (a.status === wanted) return { status: a.status, offer, duplicate: true };
    throw new DomainError("CONFLICT", `APPROVAL_${a.status}`);
  }
  if (offer.createdBy === input.userId) throw new DomainError("CONFLICT", "SELF_APPROVAL_NOT_ALLOWED"); // four eyes
  if (offer.approvalId !== approvalId) throw new DomainError("CONFLICT", "APPROVAL_PAYLOAD_CHANGED");

  // Returned, not thrown, wherever the new state must be saved.
  if (+new Date(a.expires_at) <= +now) return { ...(await expireOffer(db, tenantId, offer)), duplicate: false };
  if (hashPayload(a.payload) !== a.payload_hash || hashPayload(offerPayload(offer)) !== a.payload_hash) {
    throw new DomainError("CONFLICT", "APPROVAL_PAYLOAD_CHANGED");
  }

  if (input.decision === "REJECT") {
    await db.query("UPDATE approval_requests SET status = 'REJECTED', decided_by = $2, decided_at = now() WHERE id = $1", [approvalId, input.userId]);
    await db.query("UPDATE offers SET status = 'DRAFT', approval_id = NULL, updated_at = now() WHERE tenant_id = $1 AND id = $2", [tenantId, offer.id]);
    await db.query("UPDATE deal_timers SET status = 'DONE', processed_at = now() WHERE kind = 'OFFER_EXPIRY' AND ref_id = $1", [offer.id]);
    await transitionIf(db, tenantId, offer.opportunityId, ["OFFER_PENDING_APPROVAL"], "NEGOTIATING");
    await audit(db, tenantId, input.userId, "approval.rejected", "approval", approvalId, { offerId: offer.id });
    return { status: "REJECTED", offer: await loadOffer(db, tenantId, offer.id), duplicate: false };
  }
  if (!(await isAvailable(db, tenantId, offer.listingId))) {
    await db.query("UPDATE approval_requests SET status = 'REJECTED', decided_by = $2, decided_at = now() WHERE id = $1", [approvalId, input.userId]);
    await db.query("UPDATE offers SET status = 'WITHDRAWN', updated_at = now() WHERE tenant_id = $1 AND id = $2", [tenantId, offer.id]);
    await transitionIf(db, tenantId, offer.opportunityId, ["OFFER_PENDING_APPROVAL"], "NEGOTIATING");
    await audit(db, tenantId, input.userId, "offer.withdrawn", "offer", offer.id, { reason: "LISTING_UNAVAILABLE" });
    return { status: "REJECTED", offer: await loadOffer(db, tenantId, offer.id), reason: "LISTING_UNAVAILABLE", duplicate: false };
  }
  await db.query("UPDATE approval_requests SET status = 'APPROVED', decided_by = $2, decided_at = now() WHERE id = $1", [approvalId, input.userId]);
  await db.query("UPDATE offers SET status = 'APPROVED', updated_at = now() WHERE tenant_id = $1 AND id = $2", [tenantId, offer.id]);
  await audit(db, tenantId, input.userId, "approval.approved", "approval", approvalId, { offerId: offer.id });
  return { status: "APPROVED", offer: await loadOffer(db, tenantId, offer.id), duplicate: false };
}

async function expireOffer(db: PoolClient, tenantId: string, offer: Offer) {
  await db.query("UPDATE approval_requests SET status = 'EXPIRED' WHERE tenant_id = $1 AND id = $2 AND status IN ('PENDING', 'APPROVED')", [tenantId, offer.approvalId]);
  await db.query("UPDATE offers SET status = 'EXPIRED', updated_at = now() WHERE tenant_id = $1 AND id = $2", [tenantId, offer.id]);
  await transitionIf(db, tenantId, offer.opportunityId, ["OFFER_PENDING_APPROVAL", "OFFER_SUBMITTED"], "NEGOTIATING");
  await audit(db, tenantId, null, "offer.expired", "offer", offer.id);
  return { status: "EXPIRED", offer: await loadOffer(db, tenantId, offer.id) };
}

// Records that a broker submitted the approved offer to the seller. The system itself sends nothing.
// The offer must still be exactly what was approved: values are re-hashed now, not trusted from earlier.
export async function submitOffer(db: PoolClient, tenantId: string, input: { offerId: string; userId: string; now?: Date }) {
  const now = input.now ?? new Date();
  const offer = await lockOffer(db, tenantId, input.offerId);
  if (offer.status === "SUBMITTED") return { status: "SUBMITTED", offer, duplicate: true };
  if (offer.status !== "APPROVED" || !offer.approvalId) throw new DomainError("CONFLICT", offer.status === "EXPIRED" ? "OFFER_EXPIRED" : "OFFER_NOT_APPROVED");

  const a = (await db.query("SELECT status, payload_hash FROM approval_requests WHERE tenant_id = $1 AND id = $2", [tenantId, offer.approvalId])).rows[0];
  if (a?.status !== "APPROVED") throw new DomainError("CONFLICT", "OFFER_NOT_APPROVED");
  if (+new Date(offer.expiresAt) <= +now) return { ...(await expireOffer(db, tenantId, offer)), duplicate: false };
  if (hashPayload(offerPayload(offer)) !== a.payload_hash) {
    // The row was changed after approval. Invalidate it; nothing is submitted.
    await db.query("UPDATE approval_requests SET status = 'INVALIDATED' WHERE tenant_id = $1 AND id = $2", [tenantId, offer.approvalId]);
    await db.query("UPDATE offers SET status = 'DRAFT', approval_id = NULL, updated_at = now() WHERE tenant_id = $1 AND id = $2", [tenantId, offer.id]);
    await transitionIf(db, tenantId, offer.opportunityId, ["OFFER_PENDING_APPROVAL"], "NEGOTIATING");
    await audit(db, tenantId, input.userId, "offer.approval_invalidated", "offer", offer.id);
    // Returned, not thrown: a throw would roll back the invalidation we just saved.
    return { status: "INVALIDATED", offer: await loadOffer(db, tenantId, offer.id), duplicate: false };
  }
  if (!(await isAvailable(db, tenantId, offer.listingId))) throw new DomainError("CONFLICT", "LISTING_UNAVAILABLE");

  await db.query("UPDATE offers SET status = 'SUBMITTED', updated_at = now() WHERE tenant_id = $1 AND id = $2", [tenantId, offer.id]);
  await transition(db, tenantId, offer.opportunityId, "OFFER_SUBMITTED", input.userId);
  await audit(db, tenantId, input.userId, "offer.submitted", "offer", offer.id, { amountFils: offer.amountFils });
  return { status: "SUBMITTED", offer: await loadOffer(db, tenantId, offer.id), duplicate: false };
}

// The seller's answer, entered by the broker.
export async function recordOfferResponse(db: PoolClient, tenantId: string, input: { offerId: string; userId: string; accepted: boolean }) {
  const offer = await lockOffer(db, tenantId, input.offerId);
  const wanted = input.accepted ? "ACCEPTED" : "REJECTED";
  if (offer.status === wanted) return { offer, duplicate: true };
  if (offer.status !== "SUBMITTED") throw new DomainError("CONFLICT", `OFFER_${offer.status}`);
  await db.query("UPDATE offers SET status = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2", [tenantId, offer.id, wanted]);
  await db.query("UPDATE deal_timers SET status = 'DONE', processed_at = now() WHERE kind = 'OFFER_EXPIRY' AND ref_id = $1", [offer.id]);
  await transition(db, tenantId, offer.opportunityId, input.accepted ? "OFFER_ACCEPTED" : "NEGOTIATING", input.userId);
  await audit(db, tenantId, input.userId, `offer.${wanted.toLowerCase()}`, "offer", offer.id);
  return { offer: await loadOffer(db, tenantId, offer.id), duplicate: false };
}

export async function listOffers(db: PoolClient, tenantId: string, opportunityId: string): Promise<Offer[]> {
  const { rows } = await db.query("SELECT * FROM offers WHERE tenant_id = $1 AND opportunity_id = $2 ORDER BY created_at", [tenantId, opportunityId]);
  return rows.map(offerOf);
}

// ---- Documentation and verified closing ----

export const DOCUMENT_CODES = ["BUYER_ID", "PROOF_OF_FUNDS", "SIGNED_SALE_AGREEMENT", "TRANSFER_FEES_PAID"] as const;

export async function startDocumentation(db: PoolClient, tenantId: string, input: { opportunityId: string; userId: string }) {
  await lock(db, tenantId, input.opportunityId);
  await transition(db, tenantId, input.opportunityId, "DOCUMENTATION", input.userId);
  for (const code of DOCUMENT_CODES) {
    await db.query("INSERT INTO document_items (tenant_id, opportunity_id, code) VALUES ($1, $2, $3) ON CONFLICT (opportunity_id, code) DO NOTHING", [tenantId, input.opportunityId, code]);
  }
}

const NEXT_DOC_STATUS: Record<string, string> = { RECEIVED: "PENDING", VERIFIED: "RECEIVED" }; // new status -> required current status

export async function setDocumentStatus(
  db: PoolClient,
  tenantId: string,
  input: { opportunityId: string; code: string; status: "RECEIVED" | "VERIFIED"; userId: string },
) {
  await lock(db, tenantId, input.opportunityId);
  if ((await stageOf(db, tenantId, input.opportunityId)) !== "DOCUMENTATION") throw new DomainError("CONFLICT", "NOT_IN_DOCUMENTATION");
  const { rows } = await db.query<{ status: string }>("SELECT status FROM document_items WHERE tenant_id = $1 AND opportunity_id = $2 AND code = $3 FOR UPDATE", [tenantId, input.opportunityId, input.code]);
  if (!rows[0]) throw new DomainError("NOT_FOUND", "Document item not found");
  if (rows[0].status === input.status) return { duplicate: true };
  if (rows[0].status !== NEXT_DOC_STATUS[input.status]) throw new DomainError("CONFLICT", `DOCUMENT_${rows[0].status}`); // no skipping steps
  await db.query("UPDATE document_items SET status = $4, updated_by = $5, updated_at = now() WHERE tenant_id = $1 AND opportunity_id = $2 AND code = $3", [tenantId, input.opportunityId, input.code, input.status, input.userId]);
  await audit(db, tenantId, input.userId, `document.${input.status.toLowerCase()}`, "opportunity", input.opportunityId, { code: input.code });
  return { duplicate: false };
}

export async function listDocuments(db: PoolClient, tenantId: string, opportunityId: string) {
  const { rows } = await db.query("SELECT code, status FROM document_items WHERE tenant_id = $1 AND opportunity_id = $2 ORDER BY code", [tenantId, opportunityId]);
  return rows as { code: string; status: string }[];
}

export async function startTransfer(db: PoolClient, tenantId: string, input: { opportunityId: string; userId: string }) {
  await lock(db, tenantId, input.opportunityId);
  if ((await stageOf(db, tenantId, input.opportunityId)) === "TRANSFER_PENDING") return;
  const open = await db.query("SELECT code FROM document_items WHERE tenant_id = $1 AND opportunity_id = $2 AND status <> 'VERIFIED'", [tenantId, input.opportunityId]);
  if (open.rowCount) throw new DomainError("CONFLICT", `DOCUMENTS_NOT_VERIFIED ${open.rows.map((r) => r.code).join(",")}`);
  await transition(db, tenantId, input.opportunityId, "TRANSFER_PENDING", input.userId);
}

// Closing needs (1) every document verified, (2) the deal in TRANSFER_PENDING, (3) a trusted source that
// confirms the transfer, and (4) a staff member's explicit authorization (the caller). No evidence, no close.
export async function closeDeal(
  db: PoolClient,
  tenantId: string,
  input: { opportunityId: string; userId: string; evidenceRef: string; verification: { verified: boolean; source: string } },
) {
  await lock(db, tenantId, input.opportunityId);
  const stage = await stageOf(db, tenantId, input.opportunityId);
  if (stage === "CLOSED_WON") return { duplicate: true };
  if (stage !== "TRANSFER_PENDING") throw new DomainError("CONFLICT", `NOT_READY_TO_CLOSE ${stage}`);
  if (!input.verification.verified) throw new DomainError("CONFLICT", "TRANSFER_NOT_VERIFIED");
  const open = await db.query("SELECT 1 FROM document_items WHERE tenant_id = $1 AND opportunity_id = $2 AND status <> 'VERIFIED'", [tenantId, input.opportunityId]);
  if (open.rowCount) throw new DomainError("CONFLICT", "DOCUMENTS_NOT_VERIFIED");
  await db.query("INSERT INTO transfers (tenant_id, opportunity_id, evidence_ref, source, verified_by) VALUES ($1, $2, $3, $4, $5)", [tenantId, input.opportunityId, input.evidenceRef, input.verification.source, input.userId]);
  await transition(db, tenantId, input.opportunityId, "CLOSED_WON", input.userId);
  return { duplicate: false };
}

// ---- Durable timers ----

// Across tenants (runs as the table owner, like the other sweeps); each timer is then handled inside its tenant.
export async function listDueTimers(pool: Pool, now = new Date()) {
  const { rows } = await pool.query("SELECT tenant_id, id FROM deal_timers WHERE status = 'PENDING' AND due_at <= $1 ORDER BY due_at LIMIT 100", [now]);
  return rows.map((r) => ({ tenantId: r.tenant_id as string, timerId: r.id as string }));
}

// Safe to run twice or from two workers: the timer row is locked and only fires while PENDING.
export async function processTimer(db: PoolClient, tenantId: string, timerId: string, now = new Date()): Promise<"FIRED" | "SKIPPED"> {
  const { rows } = await db.query<{ ref_id: string; opportunity_id: string }>(
    "SELECT ref_id, opportunity_id FROM deal_timers WHERE tenant_id = $1 AND id = $2 AND status = 'PENDING' AND due_at <= $3 FOR UPDATE SKIP LOCKED",
    [tenantId, timerId, now],
  );
  if (!rows[0]) return "SKIPPED";
  await lock(db, tenantId, rows[0].opportunity_id);
  const offer = await loadOffer(db, tenantId, rows[0].ref_id);
  if (["PENDING_APPROVAL", "APPROVED", "SUBMITTED"].includes(offer.status)) await expireOffer(db, tenantId, offer);
  await db.query("UPDATE deal_timers SET status = 'DONE', processed_at = now() WHERE tenant_id = $1 AND id = $2", [tenantId, timerId]);
  return "FIRED";
}
