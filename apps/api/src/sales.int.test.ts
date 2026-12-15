import "reflect-metadata";
import { createInventorySource } from "@estateswarm/agents";
import { RUN_QUEUE, type RunJob } from "@estateswarm/contracts";
import { createPool, migrate, seed } from "@estateswarm/db";
import { executeRun } from "@estateswarm/orchestration";
import { mockLlmProvider, mockMapsProvider, mockMarketProvider, mockWebResearchProvider } from "@estateswarm/tools";
import type { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "./app.module.js";
import { signToken } from "./auth/token.js";

// End to end through HTTP: API -> Postgres -> Redis queue -> worker (in this process) -> SSE.
const TENANT_A = "a0000000-0000-4000-8000-000000000001";
const TENANT_B = "b0000000-0000-4000-8000-000000000001";
const secret = process.env.AUTH_SECRET!;
const customerA = signToken({ userId: "a0000000-0000-4000-8000-000000000202", tenantId: TENANT_A }, secret);
const brokerA = signToken({ userId: "a0000000-0000-4000-8000-000000000201", tenantId: TENANT_A }, secret);
const brokerB = signToken({ userId: "b0000000-0000-4000-8000-000000000201", tenantId: TENANT_B }, secret);

const pool = createPool(process.env.DATABASE_URL!);
const redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
let app: INestApplication;
let worker: Worker<RunJob>;
let base: string;

beforeAll(async () => {
  await migrate(pool);
  await seed(pool);
  const deps = { pool, llm: mockLlmProvider, maps: mockMapsProvider, market: mockMarketProvider, web: mockWebResearchProvider, inventory: createInventorySource(pool), config: { TASK_TIMEOUT_MS: 2000, RUN_DEADLINE_MS: 10_000 } };
  worker = new Worker<RunJob>(RUN_QUEUE, (job) => executeRun(deps, job.data), { connection: redis });
  app = await NestFactory.create(AppModule, { logger: false });
  await app.listen(0);
  base = (await app.getUrl()).replace("[::1]", "localhost");
});
afterAll(async () => {
  await worker.close();
  await app.close();
  await redis.quit();
  await pool.end();
});

const call = async (method: string, path: string, token: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: res.status === 204 ? null : await res.json() };
};

const send = (conversationId: string, text: string) =>
  call("POST", `/v1/conversations/${conversationId}/messages`, customerA, { text }, { "idempotency-key": crypto.randomUUID() });
const LISTING = "a0000000-0000-4000-8000-000000001012"; // Downtown 2BR, AVAILABLE
const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

async function finished(runId: string) {
  for (let i = 0; i < 100; i++) {
    const { body } = await call("GET", `/v1/runs/${runId}`, customerA);
    if (["COMPLETED", "SUPERSEDED", "FAILED"].includes(body.status)) return body.status as string;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("run did not finish");
}
const contents = async (conversationId: string, role: string) =>
  (await call("GET", `/v1/conversations/${conversationId}/messages`, customerA)).body.filter((m: { role: string }) => m.role === role).length;

describe("viewing flow and who may do what", () => {
  let conversationId: string;
  let opportunityId: string;
  let viewingId: string;
  let approvalId: string;
  const slot = future(3);

  it("customer requests a viewing; a replayed request returns the same one", async () => {
    const created = await call("POST", "/v1/conversations", customerA);
    ({ conversationId, opportunityId } = created.body);
    const ask = (key: string) => call("POST", `/v1/conversations/${conversationId}/viewings`, customerA, { listingId: LISTING }, { "idempotency-key": key });
    const first = await ask("v1");
    expect(first.status).toBe(201);
    ({ id: viewingId, approvalId } = first.body);
    expect((await ask("v1")).body.id).toBe(viewingId);
    expect((await ask("v2")).body.id).toBe(viewingId);
    expect((await call("GET", `/v1/conversations/${conversationId}/viewings`, customerA)).body).toHaveLength(1);
  });

  it("blocks unauthorized actions", async () => {
    const decision = { decision: "APPROVE", slots: [slot] };
    expect((await call("POST", `/v1/approvals/${approvalId}/decision`, customerA, decision)).status).toBe(403); // customer
    expect((await call("POST", `/v1/approvals/${approvalId}/decision`, brokerB, decision)).status).toBe(404); // other tenant
    expect((await call("GET", "/v1/approvals", customerA)).status).toBe(403);
    expect((await call("POST", `/v1/opportunities/${opportunityId}/takeover`, customerA)).status).toBe(403);
    expect((await call("POST", `/v1/opportunities/${opportunityId}/takeover`, brokerB)).status).toBe(404);
    expect((await call("POST", `/v1/viewings/${viewingId}/confirm`, brokerA, { slot })).status).toBe(404); // brokers do not confirm for customers
    expect((await call("POST", `/v1/viewings/${viewingId}/confirm`, customerA, { slot })).status).toBe(409); // not approved yet
  });

  it("broker approves with slots; customer confirms; both are safe to repeat", async () => {
    expect((await call("GET", "/v1/approvals", brokerA)).body.map((a: { id: string }) => a.id)).toContain(approvalId);
    const decide = () => call("POST", `/v1/approvals/${approvalId}/decision`, brokerA, { decision: "APPROVE", slots: [slot] });
    expect((await decide()).body.viewing.status).toBe("PROPOSED");
    expect((await decide()).body.duplicate).toBe(true);
    expect((await call("POST", `/v1/viewings/${viewingId}/confirm`, customerA, { slot: future(8) })).status).toBe(400); // not offered
    expect((await call("POST", `/v1/viewings/${viewingId}/confirm`, customerA, { slot })).body.status).toBe("CONFIRMED");
    expect((await call("POST", `/v1/viewings/${viewingId}/confirm`, customerA, { slot })).body.duplicate).toBe(true);
  });
});

describe("broker takeover", () => {
  it("silences the AI until released, and the broker's message is not duplicated", async () => {
    const { conversationId, opportunityId } = (await call("POST", "/v1/conversations", customerA)).body;
    expect((await call("POST", `/v1/opportunities/${opportunityId}/broker-messages`, brokerA, { text: "hi" }, { "idempotency-key": "x" })).status).toBe(409);

    expect((await call("POST", `/v1/opportunities/${opportunityId}/takeover`, brokerA)).status).toBe(204);
    const quiet = await send(conversationId, "I want to buy near Dubai Hills for AED 1-2 million.");
    expect(await finished(quiet.body.runId)).toBe("SUPERSEDED");
    expect(await contents(conversationId, "ASSISTANT")).toBe(0);

    const say = () => call("POST", `/v1/opportunities/${opportunityId}/broker-messages`, brokerA, { text: "Hello, I am your broker." }, { "idempotency-key": "same" });
    await say();
    expect((await say()).body.duplicate).toBe(true);
    expect(await contents(conversationId, "BROKER")).toBe(1);

    await call("POST", `/v1/opportunities/${opportunityId}/release`, brokerA);
    const reply = await send(conversationId, "2 bedrooms please");
    expect(await finished(reply.body.runId)).toBe("COMPLETED");
    expect(await contents(conversationId, "ASSISTANT")).toBe(1);
  });
});

describe("finance tool", () => {
  it("returns an estimate with its assumptions and rejects bad input", async () => {
    const ok = await call("POST", "/v1/finance/mortgage", customerA, { priceFils: 150_000_000, downPaymentPct: 20, annualRatePct: 5, termYears: 25 });
    expect(ok.status).toBe(200);
    expect(ok.body.monthlyPaymentFils).toBeGreaterThan(0);
    expect(ok.body.assumptions.length).toBeGreaterThan(0);
    expect((await call("POST", "/v1/finance/mortgage", customerA, { priceFils: 150_000_000 })).status).toBe(400);
  });
});

describe("questions typed into the chat", () => {
  const lastReply = async (conversationId: string) => {
    const all = (await call("GET", `/v1/conversations/${conversationId}/messages`, customerA)).body as { role: string; content: string }[];
    return all.filter((m) => m.role === "ASSISTANT").at(-1)!.content;
  };
  const ask = async (conversationId: string, text: string) => {
    const { body } = await send(conversationId, text);
    expect(await finished(body.runId)).toBe("COMPLETED");
    return { runId: body.runId as string, reply: await lastReply(conversationId) };
  };

  it("answers mortgage, market and objection messages from code, without repeating the shortlist", async () => {
    const { conversationId } = (await call("POST", "/v1/conversations", customerA)).body;

    const first = await ask(conversationId, "I want to buy near Dubai Hills for AED 1-2 million.");
    expect(first.reply).toContain("1BR apartment, park view");
    const shortlistRun = first.runId;

    // The buyer's own transcript: a statement and a question in one message.
    const mortgage = await ask(conversationId, "I would pay in mortgage. What is the mortgage procedure ?");
    expect(mortgage.reply).toContain("pre-approval");
    expect(mortgage.reply).toContain("interest rate your lender quoted"); // asks, never invents a rate

    // Nothing about the requirements changed: answered without a new search and without repeating listings.
    const again = await ask(conversationId, "What is the mortgage procedure?");
    expect(again.reply).toContain("pre-approval");
    expect(again.reply).not.toContain("1BR apartment");
    expect((await call("GET", `/v1/runs/${again.runId}`, customerA)).body.outcome).toBe("ANSWERED");

    // With a rate and a term, the payments are computed in code for what the buyer was last shown.
    const numbers = await ask(conversationId, "What would the monthly payment be at 5% over 25 years?");
    expect(numbers.reply).toMatch(/1BR apartment, park view \(AED 1,250,000\): about AED [\d,]+ per month on a AED 1,000,000 loan/);
    expect(numbers.reply).toContain("not financial or legal advice");

    const market = await ask(conversationId, "Do you think the Dubai market is good for investment now?");
    expect(market.reply).toMatch(/^(Nadia, Market Analyst|Rajan, Investment Advisor) \(AI assistant\)\n/);
    expect(market.reply).toContain("what I found on the web");
    expect(market.reply).toContain("https://example.com/dubai-market");
    expect(market.reply).toContain("not my opinion or financial advice");

    // Answer-only runs must not blank the listing cards.
    expect((await call("GET", `/v1/conversations/${conversationId}`, customerA)).body.latestCompletedRunId).not.toBe(again.runId);

    const pricey = await ask(conversationId, "That is too expensive");
    const run = (await call("GET", `/v1/runs/${pricey.runId}`, customerA)).body;
    const prices = run.recommendations.map((r: { listing: { priceFils: number } }) => r.listing.priceFils);
    expect(prices).toEqual([...prices].sort((a: number, b: number) => a - b));
    expect(prices.every((p: number) => p >= 100_000_000 && p <= 200_000_000)).toBe(true); // the budget was not stretched
    expect(pricey.reply).toContain("won't stretch your budget");
    expect(shortlistRun).not.toBe(pricey.runId);
  });
});
