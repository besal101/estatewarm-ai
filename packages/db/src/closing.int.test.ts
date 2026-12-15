import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  amendOffer,
  canTransition,
  closeDeal,
  completeViewing,
  decideOfferApproval,
  draftOffer,
  listDueTimers,
  processTimer,
  recordOfferResponse,
  requestOfferApproval,
  setDocumentStatus,
  setHold,
  startDocumentation,
  startTransfer,
  submitOffer,
} from "./closing.js";
import { createConversation } from "./conversations.js";
import { migrate } from "./migrate.js";
import { createPool, withTenant } from "./pool.js";
import { confirmViewing, decideApproval, DomainError, requestViewing } from "./sales.js";
import { BROKER_A, CUSTOMER_A, CUSTOMER_RECORD_A, MANAGER_A, seed, TENANT_A, TENANT_B } from "./seed.js";

const pool = createPool(process.env.DATABASE_URL!);
const LISTING = "a0000000-0000-4000-8000-000000001013"; // Downtown, AVAILABLE
const tx = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(pool, TENANT_A, fn);
const count = async (sql: string, ...args: unknown[]) => Number((await pool.query(sql, args)).rows[0].n);
const days = (n: number) => new Date(Date.now() + n * 86_400_000);
const code = async (p: Promise<unknown>) => p.then(() => "no error", (e: unknown) => (e instanceof DomainError ? e.message : String(e)));
const stage = async (id: string) => (await pool.query("SELECT stage FROM opportunities WHERE id = $1", [id])).rows[0].stage as string;

beforeAll(async () => {
  await migrate(pool);
  await seed(pool);
});
afterAll(async () => {
  await pool.query("UPDATE listings SET status = 'AVAILABLE' WHERE id = $1", [LISTING]);
  await pool.end();
});

// A deal that has completed a viewing of LISTING, built through the real M5 steps.
async function viewedDeal() {
  const deal = await tx((db) => createConversation(db, TENANT_A, CUSTOMER_RECORD_A));
  const v = await tx((db) => requestViewing(db, TENANT_A, { opportunityId: deal.opportunityId, listingId: LISTING, userId: CUSTOMER_A, idempotencyKey: "v" }));
  const slot = days(2).toISOString();
  await tx((db) => decideApproval(db, TENANT_A, v.approvalId!, { userId: BROKER_A, decision: "APPROVE", slots: [slot] }));
  await tx((db) => confirmViewing(db, TENANT_A, v.id, { userId: CUSTOMER_A, slot }));
  await tx((db) => completeViewing(db, TENANT_A, { viewingId: v.id, userId: BROKER_A }));
  return { ...deal, viewingId: v.id };
}
const draft = (opportunityId: string, over: Partial<Parameters<typeof draftOffer>[2]> = {}) =>
  tx((db) => draftOffer(db, TENANT_A, { opportunityId, listingId: LISTING, amountFils: 950_000_000, expiresAt: days(3), userId: BROKER_A, idempotencyKey: "o1", ...over }));
// A deal with an offer whose approval is pending, and one that is approved.
async function pendingOffer() {
  const deal = await viewedDeal();
  const offer = await draft(deal.opportunityId);
  const { approvalId } = await tx((db) => requestOfferApproval(db, TENANT_A, { offerId: offer.id, userId: BROKER_A }));
  return { ...deal, offer, approvalId };
}
const approve = (approvalId: string, userId = MANAGER_A, now?: Date) =>
  tx((db) => decideOfferApproval(db, TENANT_A, approvalId, { userId, decision: "APPROVE", ...(now ? { now } : {}) }));

describe("stage transitions are enforced by the backend", () => {
  it("allows the lifecycle in order and refuses shortcuts", () => {
    expect(canTransition("VIEWED", "NEGOTIATING")).toBe(true);
    expect(canTransition("OFFER_SUBMITTED", "NEGOTIATING")).toBe(true); // a rejected offer returns to negotiation
    expect(canTransition("NEW", "OFFER_SUBMITTED")).toBe(false);
    expect(canTransition("DOCUMENTATION", "CLOSED_WON")).toBe(false); // must pass TRANSFER_PENDING
    expect(canTransition("NEGOTIATING", "CLOSED_WON")).toBe(false);
    expect(canTransition("CLOSED_WON", "NEGOTIATING")).toBe(false);
    expect(canTransition("CLOSED_LOST", "ON_HOLD")).toBe(false);
  });

  it("an offer cannot be drafted before the listing was viewed", async () => {
    const deal = await tx((db) => createConversation(db, TENANT_A, CUSTOMER_RECORD_A));
    expect(await code(draft(deal.opportunityId))).toBe("NOT_READY_FOR_OFFER NEW");
  });

  it("a deal can be put on hold and returns to where it was", async () => {
    const deal = await viewedDeal();
    expect(await stage(deal.opportunityId)).toBe("VIEWED");
    await tx((db) => setHold(db, TENANT_A, { opportunityId: deal.opportunityId, userId: BROKER_A, hold: true }));
    expect(await stage(deal.opportunityId)).toBe("ON_HOLD");
    expect(await code(draft(deal.opportunityId))).toBe("NOT_READY_FOR_OFFER ON_HOLD");
    await tx((db) => setHold(db, TENANT_A, { opportunityId: deal.opportunityId, userId: BROKER_A, hold: false }));
    expect(await stage(deal.opportunityId)).toBe("VIEWED");
  });
});

describe("offer approval binds to the exact offer", () => {
  it("draft is idempotent, one open offer per listing", async () => {
    const deal = await viewedDeal();
    const [a, b] = await Promise.all([draft(deal.opportunityId), draft(deal.opportunityId)]);
    expect(b.id).toBe(a.id);
    expect(await count("SELECT count(*) n FROM offers WHERE opportunity_id = $1", deal.opportunityId)).toBe(1);
    expect(await code(draft(deal.opportunityId, { idempotencyKey: "other" }))).toBe("OFFER_ALREADY_OPEN");
    expect(await stage(deal.opportunityId)).toBe("NEGOTIATING");
  });

  it("needs a second person: the drafter cannot approve their own offer", async () => {
    const p = await pendingOffer();
    expect(await code(approve(p.approvalId, BROKER_A))).toBe("SELF_APPROVAL_NOT_ALLOWED");
    expect((await approve(p.approvalId)).status).toBe("APPROVED");
    expect((await approve(p.approvalId)).duplicate).toBe(true);
  });

  it("changing the amount after approval was requested invalidates the approval", async () => {
    const p = await pendingOffer();
    await tx((db) => amendOffer(db, TENANT_A, { offerId: p.offer.id, userId: BROKER_A, amountFils: 900_000_000 }));
    expect(await code(approve(p.approvalId))).toBe("APPROVAL_INVALIDATED");
    expect(await stage(p.opportunityId)).toBe("NEGOTIATING");
    // A fresh request approves the NEW amount.
    const again = await tx((db) => requestOfferApproval(db, TENANT_A, { offerId: p.offer.id, userId: BROKER_A }));
    expect(again.approvalId).not.toBe(p.approvalId);
    expect((await approve(again.approvalId)).offer.amountFils).toBe(900_000_000);
  });

  it("an offer edited behind the application's back cannot be submitted", async () => {
    const p = await pendingOffer();
    await approve(p.approvalId);
    await pool.query("UPDATE offers SET amount_fils = 100000000 WHERE id = $1", [p.offer.id]); // e.g. a bad script
    expect((await tx((db) => submitOffer(db, TENANT_A, { offerId: p.offer.id, userId: BROKER_A }))).status).toBe("INVALIDATED");
    expect(await count("SELECT count(*) n FROM offers WHERE id = $1 AND status = 'SUBMITTED'", p.offer.id)).toBe(0);
    expect(await count("SELECT count(*) n FROM approval_requests WHERE id = $1 AND status = 'INVALIDATED'", p.approvalId)).toBe(1);
  });

  it("an altered approval record is refused", async () => {
    const p = await pendingOffer();
    await pool.query("UPDATE approval_requests SET payload = jsonb_set(payload, '{amountFils}', '1') WHERE id = $1", [p.approvalId]);
    expect(await code(approve(p.approvalId))).toBe("APPROVAL_PAYLOAD_CHANGED");
  });

  it("an offer cannot be submitted before approval, and submitting twice records one submission", async () => {
    const p = await pendingOffer();
    expect(await code(tx((db) => submitOffer(db, TENANT_A, { offerId: p.offer.id, userId: BROKER_A })))).toBe("OFFER_NOT_APPROVED");
    await approve(p.approvalId);
    const submit = () => tx((db) => submitOffer(db, TENANT_A, { offerId: p.offer.id, userId: BROKER_A }));
    const [a, b] = await Promise.all([submit(), submit()]);
    expect([a.duplicate, b.duplicate].sort()).toEqual([false, true]);
    expect(await count("SELECT count(*) n FROM audit_logs WHERE entity_id = $1 AND action = 'offer.submitted'", p.offer.id)).toBe(1);
    expect(await stage(p.opportunityId)).toBe("OFFER_SUBMITTED");
  });

  it("an approval that expired cannot be used", async () => {
    const p = await pendingOffer();
    const result = await approve(p.approvalId, MANAGER_A, days(10));
    expect(result.status).toBe("EXPIRED");
    expect(await stage(p.opportunityId)).toBe("NEGOTIATING");
  });

  it("a listing that is gone withdraws the offer instead of approving it", async () => {
    const p = await pendingOffer();
    await pool.query("UPDATE listings SET status = 'SOLD' WHERE id = $1", [LISTING]);
    try {
      const result = await approve(p.approvalId);
      expect(result).toMatchObject({ status: "REJECTED", reason: "LISTING_UNAVAILABLE", offer: { status: "WITHDRAWN" } });
    } finally {
      await pool.query("UPDATE listings SET status = 'AVAILABLE' WHERE id = $1", [LISTING]);
    }
  });

  it("tenant B cannot decide tenant A's offer approval", async () => {
    const p = await pendingOffer();
    const attempt = withTenant(pool, TENANT_B, (db) => decideOfferApproval(db, TENANT_B, p.approvalId, { userId: BROKER_A, decision: "APPROVE" }));
    expect(await code(attempt)).toBe("Approval not found");
  });
});

describe("from accepted offer to verified closing", () => {
  async function acceptedDeal() {
    const p = await pendingOffer();
    await approve(p.approvalId);
    await tx((db) => submitOffer(db, TENANT_A, { offerId: p.offer.id, userId: BROKER_A }));
    await tx((db) => recordOfferResponse(db, TENANT_A, { offerId: p.offer.id, userId: BROKER_A, accepted: true }));
    return p;
  }
  const verify = (opportunityId: string, ref: string, ok: boolean) =>
    tx((db) => closeDeal(db, TENANT_A, { opportunityId, userId: BROKER_A, evidenceRef: ref, verification: { verified: ok, source: "test" } }));

  it("a rejected offer returns to negotiation", async () => {
    const p = await pendingOffer();
    await approve(p.approvalId);
    await tx((db) => submitOffer(db, TENANT_A, { offerId: p.offer.id, userId: BROKER_A }));
    await tx((db) => recordOfferResponse(db, TENANT_A, { offerId: p.offer.id, userId: BROKER_A, accepted: false }));
    expect(await stage(p.opportunityId)).toBe("NEGOTIATING");
  });

  it("walks the checklist in order and refuses to close without verified transfer evidence", async () => {
    const p = await acceptedDeal();
    expect(await stage(p.opportunityId)).toBe("OFFER_ACCEPTED");
    expect(await code(tx((db) => startTransfer(db, TENANT_A, { opportunityId: p.opportunityId, userId: BROKER_A })))).toMatch(/^INVALID_TRANSITION|DOCUMENTS_NOT_VERIFIED/);

    await tx((db) => startDocumentation(db, TENANT_A, { opportunityId: p.opportunityId, userId: BROKER_A }));
    const doc = (c: string, status: "RECEIVED" | "VERIFIED") => tx((db) => setDocumentStatus(db, TENANT_A, { opportunityId: p.opportunityId, code: c, status, userId: BROKER_A }));
    expect(await code(doc("BUYER_ID", "VERIFIED"))).toBe("DOCUMENT_PENDING"); // cannot skip RECEIVED
    for (const c of ["BUYER_ID", "PROOF_OF_FUNDS", "SIGNED_SALE_AGREEMENT"]) {
      await doc(c, "RECEIVED");
      await doc(c, "VERIFIED");
    }
    expect(await code(tx((db) => startTransfer(db, TENANT_A, { opportunityId: p.opportunityId, userId: BROKER_A })))).toBe("DOCUMENTS_NOT_VERIFIED TRANSFER_FEES_PAID");
    await doc("TRANSFER_FEES_PAID", "RECEIVED");
    await doc("TRANSFER_FEES_PAID", "VERIFIED");
    await tx((db) => startTransfer(db, TENANT_A, { opportunityId: p.opportunityId, userId: BROKER_A }));
    expect(await stage(p.opportunityId)).toBe("TRANSFER_PENDING");

    expect(await code(verify(p.opportunityId, "WRONG-REF", false))).toBe("TRANSFER_NOT_VERIFIED");
    expect(await stage(p.opportunityId)).toBe("TRANSFER_PENDING");
    expect(await count("SELECT count(*) n FROM transfers WHERE opportunity_id = $1", p.opportunityId)).toBe(0);

    await verify(p.opportunityId, "MOCK-TITLE-123456", true);
    expect(await stage(p.opportunityId)).toBe("CLOSED_WON");
    expect((await verify(p.opportunityId, "MOCK-TITLE-123456", true)).duplicate).toBe(true); // replay is harmless
    expect(await count("SELECT count(*) n FROM transfers WHERE opportunity_id = $1", p.opportunityId)).toBe(1);
  });

  it("documents cannot be handled before documentation starts", async () => {
    const p = await acceptedDeal();
    expect(await code(tx((db) => setDocumentStatus(db, TENANT_A, { opportunityId: p.opportunityId, code: "BUYER_ID", status: "RECEIVED", userId: BROKER_A })))).toBe("NOT_IN_DOCUMENTATION");
    expect(await code(verify(p.opportunityId, "MOCK-TITLE-123456", true))).toBe("NOT_READY_TO_CLOSE OFFER_ACCEPTED");
  });
});

describe("durable timers and restart recovery", () => {
  it("an overdue offer expires after a 'restart', exactly once", async () => {
    const p = await pendingOffer();
    await approve(p.approvalId);
    // Time passes while no worker is running: the timer is already overdue when the next worker starts.
    await pool.query("UPDATE deal_timers SET due_at = now() - interval '1 minute' WHERE ref_id = $1", [p.offer.id]);

    const restarted = createPool(process.env.DATABASE_URL!); // a brand-new process with no memory of anything
    try {
      const due = (await listDueTimers(restarted)).filter((t) => t.tenantId === TENANT_A);
      expect(due.length).toBeGreaterThan(0);
      const fire = (t: { tenantId: string; timerId: string }) => withTenant(restarted, t.tenantId, (db) => processTimer(db, t.tenantId, t.timerId));
      const results = await Promise.all(due.flatMap((t) => [fire(t), fire(t)])); // two workers racing on every timer
      expect(results.filter((r) => r === "FIRED").length).toBe(due.length);
    } finally {
      await restarted.end();
    }
    expect(await count("SELECT count(*) n FROM offers WHERE id = $1 AND status = 'EXPIRED'", p.offer.id)).toBe(1);
    expect(await count("SELECT count(*) n FROM audit_logs WHERE entity_id = $1 AND action = 'offer.expired'", p.offer.id)).toBe(1);
    expect(await stage(p.opportunityId)).toBe("NEGOTIATING");
  });

  it("expiry is also checked when the offer is used, so a late timer cannot let an expired offer through", async () => {
    const p = await pendingOffer();
    await approve(p.approvalId);
    const result = await tx((db) => submitOffer(db, TENANT_A, { offerId: p.offer.id, userId: BROKER_A, now: days(10) }));
    expect(result.status).toBe("EXPIRED");
  });
});
