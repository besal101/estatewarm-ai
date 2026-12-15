import { createInventorySource, type InventorySource } from "@estateswarm/agents";
import { claimRun, createPool, migrate, seed, withTenant } from "@estateswarm/db";
import { mockLlmProvider, mockMapsProvider, mockMarketProvider, mockWebResearchProvider, type MarketProvider } from "@estateswarm/tools";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { executeRun, startConversation, startTurn, type RunDeps } from "./index.js";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
const pool = createPool(process.env.DATABASE_URL);

const TENANT_A = "a0000000-0000-4000-8000-000000000001";
const TENANT_B = "b0000000-0000-4000-8000-000000000001";
const CUSTOMER_A = "a0000000-0000-4000-8000-000000000401";
const CUSTOMER_B = "b0000000-0000-4000-8000-000000000401";
const DUBAI_HILLS = "I want to buy near Dubai Hills for AED 1–2 million.";

const deps: RunDeps = {
  pool,
  llm: mockLlmProvider,
  maps: mockMapsProvider,
  market: mockMarketProvider,
  web: mockWebResearchProvider,
  inventory: createInventorySource(pool),
  config: { TASK_TIMEOUT_MS: 2000, RUN_DEADLINE_MS: 10_000 },
};
const turnDeps = { pool, llm: mockLlmProvider, config: { DEFAULT_RADIUS_METERS: 5000 } };

beforeAll(async () => {
  await migrate(pool);
  await seed(pool);
});
afterAll(() => pool.end());

// Helpers. Assertions read as the table owner, i.e. outside tenant scope, on purpose.
async function newConversation(tenantId = TENANT_A, customerId = CUSTOMER_A) {
  return (await startConversation(pool, tenantId, customerId)).conversationId;
}
const say = (conversationId: string, text: string, key: string = crypto.randomUUID(), tenantId = TENANT_A) =>
  startTurn(turnDeps, { tenantId, conversationId, text, idempotencyKey: key });
const runRow = async (runId: string) => (await pool.query("SELECT * FROM workflow_runs WHERE id = $1", [runId])).rows[0];
const replies = async (runId: string) =>
  (await pool.query("SELECT content FROM messages WHERE run_id = $1 AND role = 'ASSISTANT'", [runId])).rows.map((r) => r.content as string);
const recommended = async (runId: string) =>
  (
    await pool.query(
      `SELECT l.title, l.price_fils::bigint AS price, l.status, l.tenant_id, r.score, r.coverage, r.evidence
       FROM recommendations r JOIN listings l ON l.id = r.listing_id WHERE r.run_id = $1 ORDER BY r.rank`,
      [runId],
    )
  ).rows;
const tasks = async (runId: string) =>
  (await pool.query("SELECT agent, status, error_code FROM agent_tasks WHERE run_id = $1 ORDER BY created_at", [runId])).rows;

describe("Dubai Hills fixture (acceptance scenario 1)", () => {
  it("produces a grounded shortlist of available, in-budget, in-radius listings", async () => {
    const conversationId = await newConversation();
    const { runId } = await say(conversationId, DUBAI_HILLS);
    expect(await executeRun(deps, { tenantId: TENANT_A, runId })).toBe("COMPLETED");
    expect(await runRow(runId)).toMatchObject({ status: "COMPLETED", outcome: "SHORTLIST" });

    const recs = await recommended(runId);
    expect(recs.map((r) => r.title)).toEqual([
      "1BR apartment, park view",
      "2BR apartment, near mall",
      "2BR apartment at max budget",
      "Studio, edge of radius",
    ]);
    for (const r of recs) {
      expect(r.tenant_id).toBe(TENANT_A);
      expect(r.status).toBe("AVAILABLE");
      expect(Number(r.price)).toBeLessThanOrEqual(2_000_000_00);
      expect(Number(r.coverage)).toBeGreaterThan(0);
      expect(r.evidence.evidence.map((e: { source: string }) => e.source)).toContain("internal-inventory");
    }

    const [reply] = await replies(runId);
    expect(reply).toContain("1BR apartment, park view");
    expect(reply).not.toContain("Studio, edge of radius"); // only the top 3 are presented
    expect(reply).toContain("assumed a 5 km radius");
    expect(reply).toContain("fictional");
    expect(reply).toContain("How many bedrooms"); // one or two qualification questions

    expect((await tasks(runId)).map((t) => t.agent).sort()).toEqual(
      ["consultant", "geo", "inventory", "market", "requirements", "supervisor"],
    );

    // Unknown preferences stay unknown (scenario 8).
    const prefs = (await pool.query("SELECT requirements FROM customer_preferences cp JOIN conversations c ON c.opportunity_id = cp.opportunity_id WHERE c.id = $1", [conversationId])).rows;
    expect(prefs).toHaveLength(1);
    expect(prefs[0].requirements.bedrooms).toBeUndefined();
    expect(prefs[0].requirements.purpose).toBeUndefined();
  });

  it("tenant B gets only tenant B's listings for the same request", async () => {
    const { runId } = await say(await newConversation(TENANT_B, CUSTOMER_B), DUBAI_HILLS, undefined, TENANT_B);
    await executeRun(deps, { tenantId: TENANT_B, runId });
    expect((await recommended(runId)).map((r) => r.title)).toEqual(["Tenant B 2BR apartment"]);
  });
});

describe("requirement versions (scenario 2: stale runs)", () => {
  it("an old run cannot overwrite the shortlist after the budget changed", async () => {
    const conversationId = await newConversation();
    const first = await say(conversationId, DUBAI_HILLS);
    const second = await say(conversationId, "Actually, change max budget to 1.5M");

    // The first run is processed AFTER the buyer changed the budget.
    expect(await executeRun(deps, { tenantId: TENANT_A, runId: first.runId })).toBe("SUPERSEDED");
    expect(await recommended(first.runId)).toEqual([]);
    expect(await replies(first.runId)).toEqual([]);

    expect(await executeRun(deps, { tenantId: TENANT_A, runId: second.runId })).toBe("COMPLETED");
    const recs = await recommended(second.runId);
    expect(recs.length).toBeGreaterThan(0);
    expect(recs.every((r) => Number(r.price) <= 1_500_000_00)).toBe(true);
  });

  it("a message that changes nothing keeps the version", async () => {
    const conversationId = await newConversation();
    const a = await say(conversationId, DUBAI_HILLS);
    const b = await say(conversationId, "thank you");
    expect((await runRow(b.runId)).requirements_version).toBe((await runRow(a.runId)).requirements_version);
  });
});

describe("failures (scenarios 3 and 4)", () => {
  it("a market timeout still returns internal results, with a disclosure", async () => {
    const hangingMarket: MarketProvider = { searchComparables: () => new Promise(() => {}) };
    const { runId } = await say(await newConversation(), DUBAI_HILLS);
    // 1 s: plenty for the database searches, but the hanging market provider never answers.
    const slowDeps = { ...deps, market: hangingMarket, config: { ...deps.config, TASK_TIMEOUT_MS: 1000 } };
    const result = await executeRun(slowDeps, { tenantId: TENANT_A, runId });

    expect(result).toBe("COMPLETED");
    expect((await tasks(runId)).find((t) => t.agent === "market")).toMatchObject({ status: "FAILED", error_code: "TIMEOUT" });
    const recs = await recommended(runId);
    expect(recs).toHaveLength(4);
    expect(recs.every((r) => r.evidence.components.marketValue === undefined)).toBe(true);
    expect((await replies(runId))[0]).toContain("market comparables was unavailable");
  });

  it("'all sources failed' and 'no matches' are different answers", async () => {
    const broken: InventorySource = {
      searchNearby: async () => { throw new Error("db down"); },
      searchCommunity: async () => { throw new Error("db down"); },
      findCommunity: async () => null,
    };
    const failed = await say(await newConversation(), DUBAI_HILLS);
    await executeRun({ ...deps, inventory: broken }, { tenantId: TENANT_A, runId: failed.runId });
    expect(await runRow(failed.runId)).toMatchObject({ status: "COMPLETED", outcome: "SEARCH_FAILED" });
    expect((await replies(failed.runId))[0]).toContain("could not search");

    const none = await say(await newConversation(), "I want to buy near Dubai Hills for AED 100k-200k");
    await executeRun(deps, { tenantId: TENANT_A, runId: none.runId });
    expect(await runRow(none.runId)).toMatchObject({ status: "COMPLETED", outcome: "NO_MATCHES" });
    expect((await replies(none.runId))[0]).toContain("widen the area or adjust the budget");
  });

  it("asks for details instead of searching when the location is unknown", async () => {
    const { runId } = await say(await newConversation(), "Hi, I'd like to buy an apartment");
    await executeRun(deps, { tenantId: TENANT_A, runId });
    expect(await runRow(runId)).toMatchObject({ outcome: "NEED_DETAILS" });
    expect((await tasks(runId)).map((t) => t.agent)).not.toContain("geo");
  });
});

describe("duplicates and restarts (scenario 7)", () => {
  it("a replayed message returns the same run and stores one message", async () => {
    const conversationId = await newConversation();
    const first = await say(conversationId, DUBAI_HILLS, "key-1");
    const again = await say(conversationId, DUBAI_HILLS, "key-1");
    expect(again).toMatchObject({ runId: first.runId, duplicate: true });
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM messages WHERE conversation_id = $1", [conversationId]);
    expect(rows[0].n).toBe(1);
  });

  it("running the same run twice writes one reply", async () => {
    const { runId } = await say(await newConversation(), DUBAI_HILLS);
    expect(await executeRun(deps, { tenantId: TENANT_A, runId })).toBe("COMPLETED");
    expect(await executeRun(deps, { tenantId: TENANT_A, runId })).toBe("SKIPPED");
    expect(await replies(runId)).toHaveLength(1);
  });

  it("a run left RUNNING by a crashed worker is resumed", async () => {
    const { runId } = await say(await newConversation(), DUBAI_HILLS);
    await withTenant(pool, TENANT_A, (db) => claimRun(db, TENANT_A, runId)); // worker claimed it, then "crashed"
    expect(await executeRun(deps, { tenantId: TENANT_A, runId })).toBe("COMPLETED");
    expect(await runRow(runId)).toMatchObject({ status: "COMPLETED", attempts: 2 });
    expect(await replies(runId)).toHaveLength(1);
  });

  it("another tenant cannot execute the run", async () => {
    const { runId } = await say(await newConversation(), DUBAI_HILLS);
    expect(await executeRun(deps, { tenantId: TENANT_B, runId })).toBe("SKIPPED");
    expect((await runRow(runId)).status).toBe("QUEUED");
  });
});
