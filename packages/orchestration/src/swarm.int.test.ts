import { createInventorySource, type InventorySource } from "@estateswarm/agents";
import { claimRun, createPool, migrate, seed, withTenant } from "@estateswarm/db";
import { mockLlmProvider, mockMapsProvider, mockMarketProvider, mockWebResearchProvider, type AgentTool, type ChatAgentProvider, type MarketProvider } from "@estateswarm/tools";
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
    expect(reply).toContain("I'd start with 1BR apartment, park view");
    expect(reply).toContain("AED 750,000 below your price limit");
    expect(reply).toContain("2 fictional comparables");
    expect(reply).toContain("Request viewing");
    expect(reply).toContain("How many bedrooms"); // one or two qualification questions

    expect((await tasks(runId)).map((t) => t.agent).sort()).toEqual(
      ["consultant", "finance", "geo", "inventory", "investment", "market", "rank", "requirements", "sales", "supervisor"],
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
  it("still enforces the buyer's radius if the nearby branch fails", async () => {
    const { runId } = await say(await newConversation(), "I want to buy near Dubai Hills within 1 km.");
    const inventory = { ...deps.inventory, searchNearby: async () => { throw new Error("offline"); } };
    expect(await executeRun({ ...deps, inventory }, { tenantId: TENANT_A, runId })).toBe("COMPLETED");
    expect((await recommended(runId)).map((r) => r.title)).toEqual(["1BR apartment, park view"]);
    expect((await replies(runId))[0]).toContain("nearby search was unavailable");
  });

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

// The persona writes the reply itself and calls tools. A scripted "model" stands in for OpenAI.
describe("agentic persona reply", () => {
  type Script = (call: (name: string, args?: Record<string, unknown>) => Promise<unknown>) => Promise<string>;
  const agentWith = (script: Script, seen: { toolErrors: string[]; persona?: string } = { toolErrors: [] }): ChatAgentProvider => ({
    async reply(input) {
      const observed = [JSON.stringify(input.context)];
      const used: string[] = [];
      seen.persona = input.persona.name;
      const call = async (name: string, args: Record<string, unknown> = {}) => {
        const tool = input.tools.find((x: AgentTool) => x.name === name)!;
        try {
          const result = await tool.run(args);
          observed.push(JSON.stringify(result));
          used.push(name);
          return result;
        } catch (error) {
          seen.toolErrors.push((error as Error).message);
          return { error: (error as Error).message };
        }
      };
      return { text: await script(call), observed: observed.join("\n"), toolsUsed: used };
    },
  });
  const consultantSummary = async (runId: string) =>
    (await pool.query("SELECT summary FROM agent_tasks WHERE run_id = $1 AND agent = 'consultant'", [runId])).rows[0].summary as Record<string, unknown>;
  const run = async (agent: ChatAgentProvider, text: string) => {
    const conversationId = await newConversation();
    const { runId } = await say(conversationId, text);
    expect(await executeRun({ ...deps, agent }, { tenantId: TENANT_A, runId })).toBe("COMPLETED");
    return runId;
  };

  it("lets the persona look things up and write the answer; code adds the label and the demo-data note", async () => {
    const seen = { toolErrors: [] as string[] };
    const runId = await run(
      agentWith(async (call) => {
        await call("get_shortlist");
        await call("mortgage_estimate", { priceAed: 1250000, annualRatePct: 5, termYears: 25 }); // the buyer gave no rate: refused
        return "I found a few good matches near Dubai Hills. The 1BR apartment with the park view is AED 1,250,000. Which matters more to you, space or location?";
      }, seen),
      DUBAI_HILLS,
    );
    const [reply] = await replies(runId);
    expect(reply).toMatch(/^Buyer's Agent \(AI assistant\)\nI found a few good matches/);
    expect(reply).toContain("Demo data: these listings are fictional.");
    expect(seen.toolErrors.join()).toContain("has not given a rate");
    expect(await consultantSummary(runId)).toMatchObject({ agentic: true, persona: "Priya", toolsUsed: ["get_shortlist"] });
    expect((await recommended(runId)).length).toBeGreaterThan(0); // the cards still come from the code-run search
  });

  it("falls back to the code-written answer when the persona states a figure nobody gave it", async () => {
    const runId = await run(agentWith(async () => "Great news, there is a 1BR for only AED 999,999 right now."), DUBAI_HILLS);
    const [reply] = await replies(runId);
    expect(reply).not.toContain("999,999");
    expect(reply).toContain("1BR apartment, park view: AED 1,250,000");
    expect(await consultantSummary(runId)).toMatchObject({ agentFellBack: expect.stringContaining("999999") });
  });

  it("answers a market question by calling web research, and code adds the sources", async () => {
    const seen = { toolErrors: [] as string[], persona: undefined as string | undefined };
    const runId = await run(
      agentWith(async (call) => {
        await call("web_research", { question: "Is Dubai property a good investment now?" });
        return "Opinions are split, and nobody can promise where prices go. It depends on the building and how long you hold.";
      }, seen),
      "Do you think the Dubai market is good for investment now?",
    );
    const [reply] = await replies(runId);
    expect(reply).toMatch(/^(Market Analyst|Investment Advisor) \(AI assistant\)\nOpinions are split/);
    expect(reply).toContain("Sources:");
    expect(reply).toContain("https://example.com/dubai-market");
    expect(await recommended(runId)).toHaveLength(0);
  });

  it("falls back to the evidence when a sales reply omits the top property", async () => {
    const runId = await run(agentWith(async () => "You should look at a villa instead."), DUBAI_HILLS);
    expect((await replies(runId))[0]).toContain("1BR apartment, park view");
    expect(await consultantSummary(runId)).toMatchObject({ agentFellBack: "missing top recommendation" });
  });

  it("falls back when the agent crashes", async () => {
    const broken: ChatAgentProvider = { reply: async () => { throw new Error("openai down"); } };
    const runId = await run(broken, DUBAI_HILLS);
    expect((await replies(runId))[0]).toContain("Here are");
    expect(await consultantSummary(runId)).toMatchObject({ agentFellBack: "openai down" });
  });
});

describe("a question about a listing already shown", () => {
  it("refreshes all three sources without changing the budget or repeating the cards", async () => {
    const conversationId = await newConversation();
    const first = await say(conversationId, DUBAI_HILLS);
    await executeRun(deps, { tenantId: TENANT_A, runId: first.runId });

    const second = await say(conversationId, "Do you think 1050000 studio is good fit ?");
    expect(await executeRun(deps, { tenantId: TENANT_A, runId: second.runId })).toBe("COMPLETED");
    expect(await runRow(second.runId)).toMatchObject({ outcome: "ANSWERED", requirements_version: (await runRow(first.runId)).requirements_version });
    const [reply] = await replies(second.runId);
    expect((await tasks(second.runId)).map((t) => t.agent)).toEqual(expect.arrayContaining(["inventory", "geo", "market", "rank"]));
    expect(await recommended(second.runId)).toHaveLength(0);
    expect(reply).toContain("how the options I showed you stack up");
    expect(reply).toContain("1BR apartment, park view: AED 1,250,000, 1 bedroom");
    expect(reply).not.toContain("AED 1,000,000–AED 1,050,000"); // the budget was not rewritten from "1050000"
  });
});

describe("full research on customer messages", () => {
  it("runs three analysts concurrently, shares the location and joins once before replying", async () => {
    const { runId } = await say(await newConversation(), DUBAI_HILLS);
    const started = new Set<string>();
    let geocodes = 0;
    let release!: () => void;
    const allStarted = new Promise<void>((resolve) => { release = resolve; });
    const result = await executeRun({
      ...deps,
      inventory: {
        ...deps.inventory,
        findCommunity: async (...args) => {
          geocodes++;
          return deps.inventory.findCommunity(...args);
        },
      },
      specialist: async ({ source }) => {
        started.add(source);
        if (started.size === 3) release();
        await allStarted; // a serial graph times out and falls back, which fails the assertions
        return ({ inventory: "space", geo: "radius", market: "sample" } as const)[source];
      },
    }, { tenantId: TENANT_A, runId });
    expect(result).toBe("COMPLETED");
    expect(geocodes).toBe(1);
    const trace = await pool.query("SELECT agent, summary FROM agent_tasks WHERE run_id = $1 ORDER BY created_at", [runId]);
    expect(trace.rows.map((r) => r.agent)).toEqual(["requirements", "supervisor", expect.any(String), expect.any(String), expect.any(String), "rank", expect.any(String), expect.any(String), expect.any(String), "consultant"]);
    expect(trace.rows.slice(2, 5).map((r) => r.agent).sort()).toEqual(["geo", "inventory", "market"]);
    for (const task of trace.rows.slice(2, 5)) expect(task.summary.insight.mode).toBe("model");
    expect(await replies(runId)).toHaveLength(1);
    expect((await replies(runId))[0]).toContain("780 sq ft");
    expect((await recommended(runId))[0].title).toBe("1BR apartment, park view");
  });

  it("keeps evidence and ranking when an analyst fails", async () => {
    const { runId } = await say(await newConversation(), DUBAI_HILLS);
    const specialist = async () => { throw new Error("provider unavailable"); };
    await executeRun({ ...deps, specialist }, { tenantId: TENANT_A, runId });
    expect((await recommended(runId))[0].evidence.components.marketValue).toBeDefined();
    expect((await replies(runId))[0]).toContain("AED 750,000 below your price limit");
    const fallback = await pool.query("SELECT agent FROM agent_tasks WHERE run_id = $1 AND summary->'insight'->>'mode' = 'fallback'", [runId]);
    expect(fallback.rows).toHaveLength(3);
  });

  it("refreshes mortgage, market and arbitrary follow-ups with one web lookup only for opinion", async () => {
    const conversationId = await newConversation();
    let webCalls = 0;
    const web = { answer: async () => {
      webCalls++;
      return mockWebResearchProvider.answer("test", undefined);
    } };
    for (const text of [DUBAI_HILLS, "What would the monthly payment be at 5% over 25 years?", "Will prices rise?", "Tell me more"]) {
      const { runId } = await say(conversationId, text);
      expect(await executeRun({ ...deps, web }, { tenantId: TENANT_A, runId })).toBe("COMPLETED");
      const agents = (await tasks(runId)).map((t) => t.agent);
      expect(agents).toEqual(expect.arrayContaining(["inventory", "geo", "market"]));
      expect(agents.slice(-4, -1).sort()).toEqual(["finance", "investment", "sales"]);
      expect(agents.slice(-5)).toEqual(["rank", expect.any(String), expect.any(String), expect.any(String), "consultant"]);
      expect(await replies(runId)).toHaveLength(1);
      if (text === "Will prices rise?") {
        expect((await runRow(runId)).outcome).toBe("ANSWERED");
        expect((await replies(runId))[0]).toContain("https://example.com/dubai-market");
      }
    }
    expect(webCalls).toBe(1);
  });

  it("combines a new property search and an opinion question even if the web is down", async () => {
    const { runId } = await say(await newConversation(), DUBAI_HILLS + " Is it a good time to buy?");
    const web = { answer: async () => { throw new Error("offline"); } };
    await executeRun({ ...deps, web }, { tenantId: TENANT_A, runId });
    expect((await runRow(runId)).outcome).toBe("SHORTLIST");
    expect(await recommended(runId)).toHaveLength(4);
    expect((await replies(runId))[0]).toContain("web research was unavailable");
    expect((await replies(runId))[0]).toContain("Request viewing");
  });
});

describe("early voice ranking", () => {
  it("publishes a checked candidate while analysts work, and silences an interrupted turn with unchanged criteria", async () => {
    const conversationId = await newConversation();
    const voice = () => startTurn(turnDeps,{tenantId:TENANT_A,conversationId,idempotencyKey:crypto.randomUUID(),
      text:"I want to buy an apartment near Dubai Hills for under two million dirhams.",source:"voice"});
    const {runId} = await voice();
    const {getVoiceReply} = await import("@estateswarm/db");
    const read = () => withTenant(pool,TENANT_A,db => getVoiceReply(db,TENANT_A,conversationId,runId));
    let release!: () => void;
    const wait = new Promise<void>((resolve) => { release = resolve; });
    const running = executeRun({...deps,specialist:async () => { await wait; return "budget"; }},{tenantId:TENANT_A,runId});
    try {
      let result = await read();
      for(let i=0;i<60 && !result?.lead;i++) {
        await new Promise((r) => setTimeout(r,20));
        result = await read();
      }
      expect(result?.lead).toBeTruthy();
      expect(result?.content).toBeNull();
      expect(await withTenant(pool,TENANT_B,db => getVoiceReply(db,TENANT_B,conversationId,runId))).toBeUndefined();
      const next = await voice();
      expect(await read()).toBeUndefined();
      release();
      expect(await running).toBe("SUPERSEDED");
      expect(await executeRun(deps,{tenantId:TENANT_A,runId:next.runId})).toBe("COMPLETED");
    } finally {
      release();
      await running;
    }
  });
});
