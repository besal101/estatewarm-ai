import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createConversation } from "./conversations.js";
import { createPool, withTenant } from "./pool.js";
import { migrate } from "./migrate.js";
import {
  confirmViewing,
  createFollowUp,
  decideApproval,
  DomainError,
  hashPayload,
  insertBrokerMessage,
  processFollowUp,
  requestViewing,
  setConsent,
  setTakeover,
} from "./sales.js";
import { BROKER_A, CUSTOMER_A, CUSTOMER_RECORD_A, seed, TENANT_A, TENANT_B } from "./seed.js";

const pool = createPool(process.env.DATABASE_URL!);
const LISTING = "a0000000-0000-4000-8000-000000001011"; // Downtown 1BR, AVAILABLE
const SOLD = "a0000000-0000-4000-8000-000000001004";
const tx = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(pool, TENANT_A, fn);
const count = async (sql: string, ...args: unknown[]) => Number((await pool.query(sql, args)).rows[0].n);
const future = (days: number) => new Date(Date.now() + days * 86_400_000);

// Each test gets its own deal, so tests do not disturb one another.
async function newDeal() {
  return tx((db) => createConversation(db, TENANT_A, CUSTOMER_RECORD_A));
}
const errorCode = async (p: Promise<unknown>) => p.then(() => "no error", (e: unknown) => (e instanceof DomainError ? e.message : String(e)));

beforeAll(async () => {
  await migrate(pool);
  await seed(pool);
});
afterAll(async () => {
  await pool.query("UPDATE listings SET status = 'AVAILABLE' WHERE id = $1", [LISTING]);
  await pool.end();
});

describe("viewings and approvals", () => {
  it("replayed or repeated requests create one viewing and one approval", async () => {
    const { opportunityId } = await newDeal();
    const ask = (key: string) => tx((db) => requestViewing(db, TENANT_A, { opportunityId, listingId: LISTING, userId: CUSTOMER_A, idempotencyKey: key }));
    const first = await ask("k1");
    const [replay, other] = await Promise.all([ask("k1"), ask("k2")]); // concurrent too
    expect(first.duplicate).toBeUndefined();
    expect([replay.id, other.id]).toEqual([first.id, first.id]);
    expect(await count("SELECT count(*) n FROM viewings WHERE opportunity_id = $1", opportunityId)).toBe(1);
    expect(await count("SELECT count(*) n FROM approval_requests WHERE opportunity_id = $1", opportunityId)).toBe(1);
  });

  it("refuses to request an unavailable listing", async () => {
    const { opportunityId } = await newDeal();
    expect(await errorCode(tx((db) => requestViewing(db, TENANT_A, { opportunityId, listingId: SOLD, userId: CUSTOMER_A, idempotencyKey: "x" })))).toBe("LISTING_UNAVAILABLE");
  });

  it("approve -> confirm, each safe to repeat; the stage follows", async () => {
    const { opportunityId } = await newDeal();
    const v = await tx((db) => requestViewing(db, TENANT_A, { opportunityId, listingId: LISTING, userId: CUSTOMER_A, idempotencyKey: "a" }));
    const slot = future(2).toISOString();
    const decide = (decision: "APPROVE" | "REJECT") => tx((db) => decideApproval(db, TENANT_A, v.approvalId!, { userId: BROKER_A, decision, slots: [slot] }));

    expect((await decide("APPROVE")).viewing?.status).toBe("PROPOSED");
    expect((await decide("APPROVE")).duplicate).toBe(true);
    expect(await errorCode(decide("REJECT"))).toBe("APPROVAL_APPROVED");

    const confirm = (s: string) => tx((db) => confirmViewing(db, TENANT_A, v.id, { userId: CUSTOMER_A, slot: s }));
    expect(await errorCode(confirm(future(9).toISOString()))).toBe("Slot was not offered");
    expect((await confirm(slot)).status).toBe("CONFIRMED");
    expect((await confirm(slot)).duplicate).toBe(true);
    expect(await count("SELECT count(*) n FROM audit_logs WHERE entity_id = $1 AND action = 'viewing.confirmed'", v.id)).toBe(1);
    expect(await count("SELECT count(*) n FROM opportunities WHERE id = $1 AND stage = 'VIEWING_CONFIRMED'", opportunityId)).toBe(1);
  });

  it("a listing that sells before the confirmation cancels the viewing", async () => {
    const { opportunityId } = await newDeal();
    const v = await tx((db) => requestViewing(db, TENANT_A, { opportunityId, listingId: LISTING, userId: CUSTOMER_A, idempotencyKey: "u" }));
    const slot = future(2).toISOString();
    await tx((db) => decideApproval(db, TENANT_A, v.approvalId!, { userId: BROKER_A, decision: "APPROVE", slots: [slot] }));
    await pool.query("UPDATE listings SET status = 'SOLD' WHERE id = $1", [LISTING]);
    try {
      const result = await tx((db) => confirmViewing(db, TENANT_A, v.id, { userId: CUSTOMER_A, slot }));
      expect(result).toMatchObject({ status: "CANCELLED", cancelReason: "LISTING_UNAVAILABLE" });
      // The cancellation was saved, not rolled back.
      expect(await count("SELECT count(*) n FROM viewings WHERE id = $1 AND status = 'CANCELLED'", v.id)).toBe(1);
    } finally {
      await pool.query("UPDATE listings SET status = 'AVAILABLE' WHERE id = $1", [LISTING]);
    }
  });

  it("an approval whose payload was altered is refused", async () => {
    const { opportunityId } = await newDeal();
    const v = await tx((db) => requestViewing(db, TENANT_A, { opportunityId, listingId: LISTING, userId: CUSTOMER_A, idempotencyKey: "t" }));
    await pool.query("UPDATE approval_requests SET payload = payload || '{\"listingId\": \"a0000000-0000-4000-8000-000000001012\"}' WHERE id = $1", [v.approvalId]);
    expect(await errorCode(tx((db) => decideApproval(db, TENANT_A, v.approvalId!, { userId: BROKER_A, decision: "APPROVE", slots: [future(2).toISOString()] })))).toBe("APPROVAL_PAYLOAD_CHANGED");
  });

  it("an expired approval cannot be approved", async () => {
    const { opportunityId } = await newDeal();
    const v = await tx((db) => requestViewing(db, TENANT_A, { opportunityId, listingId: LISTING, userId: CUSTOMER_A, idempotencyKey: "e" }));
    const result = await tx((db) => decideApproval(db, TENANT_A, v.approvalId!, { userId: BROKER_A, decision: "APPROVE", slots: [future(9).toISOString()], now: future(3) }));
    expect(result).toMatchObject({ status: "EXPIRED", viewing: { status: "CANCELLED" } });
  });

  it("tenant B cannot see or decide tenant A's approval", async () => {
    const { opportunityId } = await newDeal();
    const v = await tx((db) => requestViewing(db, TENANT_A, { opportunityId, listingId: LISTING, userId: CUSTOMER_A, idempotencyKey: "b" }));
    const attempt = withTenant(pool, TENANT_B, (db) => decideApproval(db, TENANT_B, v.approvalId!, { userId: BROKER_A, decision: "APPROVE", slots: [future(2).toISOString()] }));
    expect(await errorCode(attempt)).toBe("Approval not found");
  });

  it("hashPayload ignores key order", () => {
    expect(hashPayload({ a: 1, b: 2 })).toBe(hashPayload({ b: 2, a: 1 }));
    expect(hashPayload({ a: 1 })).not.toBe(hashPayload({ a: 2 }));
  });
});

describe("consent-aware follow-up", () => {
  const due = new Date(Date.now() - 1000);
  const make = async (opportunityId: string, text = "Checking in about your viewing.") =>
    tx((db) => createFollowUp(db, TENANT_A, { opportunityId, userId: BROKER_A, text, dueAt: due }));
  const run = (taskId: string) => tx((db) => processFollowUp(db, TENANT_A, taskId));
  const consent = (granted: boolean) => tx((db) => setConsent(db, TENANT_A, { customerId: CUSTOMER_RECORD_A, userId: CUSTOMER_A, channel: "CHAT", granted }));
  const sentMessages = (conversationId: string, text: string) => count("SELECT count(*) n FROM messages WHERE conversation_id = $1 AND content = $2", conversationId, text);

  it("is blocked without consent", async () => {
    await consent(false);
    const deal = await newDeal();
    const id = await make(deal.opportunityId);
    expect(await run(id)).toBe("BLOCKED");
    expect(await count("SELECT count(*) n FROM follow_up_tasks WHERE id = $1 AND reason = 'NO_CONSENT'", id)).toBe(1);
  });

  it("sends once even when processed twice", async () => {
    await consent(true);
    const deal = await newDeal();
    const text = `Follow-up ${crypto.randomUUID()}`;
    const id = await make(deal.opportunityId, text);
    const results = await Promise.all([run(id), run(id)]);
    expect(results.sort()).toEqual(["SENT", "SKIPPED"]);
    expect(await sentMessages(deal.conversationId, text)).toBe(1);
  });

  it("opt-out cancels a task that was already queued", async () => {
    await consent(true);
    const deal = await newDeal();
    const text = `Queued ${crypto.randomUUID()}`;
    const id = await make(deal.opportunityId, text);
    await consent(false);
    expect(await run(id)).toBe("SKIPPED");
    expect(await sentMessages(deal.conversationId, text)).toBe(0);
    expect(await count("SELECT count(*) n FROM follow_up_tasks WHERE id = $1 AND status = 'CANCELLED' AND reason = 'OPT_OUT'", id)).toBe(1);
  });

  it("re-checks consent at send time, not only when queued", async () => {
    await consent(true);
    const deal = await newDeal();
    const id = await make(deal.opportunityId);
    // Revoked behind the application's back (e.g. another process): the send-time check still stops it.
    await pool.query("UPDATE customer_consents SET revoked_at = now() WHERE customer_id = $1", [CUSTOMER_RECORD_A]);
    expect(await run(id)).toBe("BLOCKED");
    await consent(true);
  });

  it("limits to one follow-up per 24 hours and respects a broker takeover", async () => {
    await consent(true);
    const deal = await newDeal();
    expect(await run(await make(deal.opportunityId, "one"))).toBe("SENT");
    expect(await run(await make(deal.opportunityId, "two"))).toBe("BLOCKED");

    const other = await newDeal();
    await tx((db) => setTakeover(db, TENANT_A, { opportunityId: other.opportunityId, userId: BROKER_A, takeover: true }));
    const id = await make(other.opportunityId);
    expect(await run(id)).toBe("BLOCKED");
    expect(await count("SELECT count(*) n FROM follow_up_tasks WHERE id = $1 AND reason = 'BROKER_TAKEOVER'", id)).toBe(1);
  });
});

describe("broker takeover", () => {
  it("broker messages need a takeover first and are not duplicated by retries", async () => {
    const deal = await newDeal();
    const say = () => tx((db) => insertBrokerMessage(db, TENANT_A, { opportunityId: deal.opportunityId, userId: BROKER_A, text: "Hello, I am your broker.", idempotencyKey: "m1" }));
    expect(await errorCode(say())).toBe("TAKE_OVER_FIRST");
    await tx((db) => setTakeover(db, TENANT_A, { opportunityId: deal.opportunityId, userId: BROKER_A, takeover: true }));
    expect((await say()).duplicate).toBe(false);
    expect((await say()).duplicate).toBe(true);
    expect(await count("SELECT count(*) n FROM messages WHERE conversation_id = $1 AND role = 'BROKER'", deal.conversationId)).toBe(1);
  });
});
