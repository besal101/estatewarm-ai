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
const managerA = signToken({ userId: "a0000000-0000-4000-8000-000000000203", tenantId: TENANT_A }, secret);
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

const LISTING = "a0000000-0000-4000-8000-000000001014"; // Downtown, AVAILABLE
const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const open = (token: string, method: string, path: string, body?: unknown, key?: string) =>
  call(method, path, token, body, key ? { "idempotency-key": key } : {});

describe("negotiation to verified closing, over HTTP", () => {
  let opportunityId: string;
  let viewingId: string;
  let offerId: string;
  let approvalId: string;

  it("gets a deal to VIEWED through the viewing flow", async () => {
    const created = (await call("POST", "/v1/conversations", customerA)).body;
    opportunityId = created.opportunityId;
    const v = await open(customerA, "POST", `/v1/conversations/${created.conversationId}/viewings`, { listingId: LISTING }, "v1");
    viewingId = v.body.id;
    const slot = future(3);
    await call("POST", `/v1/approvals/${v.body.approvalId}/decision`, brokerA, { decision: "APPROVE", slots: [slot] });
    await call("POST", `/v1/viewings/${viewingId}/confirm`, customerA, { slot });
    expect((await call("POST", `/v1/viewings/${viewingId}/complete`, customerA)).status).toBe(403);
    expect((await call("POST", `/v1/viewings/${viewingId}/complete`, brokerA)).status).toBe(201);
    expect((await call("GET", `/v1/opportunities/${opportunityId}`, brokerA)).body.stage).toBe("VIEWED");
  });

  it("blocks unauthorized actions", async () => {
    const offer = { listingId: LISTING, amountFils: 900_000_000, expiresAt: future(3) };
    expect((await open(customerA, "POST", `/v1/opportunities/${opportunityId}/offers`, offer, "x")).status).toBe(403);
    expect((await open(brokerB, "POST", `/v1/opportunities/${opportunityId}/offers`, offer, "x")).status).toBe(404); // other brokerage
    expect((await open(brokerA, "POST", `/v1/opportunities/${opportunityId}/offers`, { ...offer, amountFils: -5 }, "x")).status).toBe(400);
    expect((await call("POST", `/v1/opportunities/${opportunityId}/close`, customerA, { evidenceRef: "MOCK-TITLE-123456" })).status).toBe(403);
  });

  it("drafts an offer; the drafter cannot approve it, a manager can", async () => {
    const offer = { listingId: LISTING, amountFils: 900_000_000, expiresAt: future(3) };
    const drafted = await open(brokerA, "POST", `/v1/opportunities/${opportunityId}/offers`, offer, "o1");
    expect(drafted.status).toBe(201);
    offerId = drafted.body.id;
    expect((await open(brokerA, "POST", `/v1/opportunities/${opportunityId}/offers`, offer, "o1")).body.id).toBe(offerId); // replay

    approvalId = (await call("POST", `/v1/offers/${offerId}/request-approval`, brokerA)).body.approvalId;
    expect((await call("POST", `/v1/offers/${offerId}/submit`, brokerA)).status).toBe(409); // not approved yet
    expect((await call("POST", `/v1/approvals/${approvalId}/decision`, customerA, { decision: "APPROVE" })).status).toBe(403);
    expect((await call("POST", `/v1/approvals/${approvalId}/decision`, brokerB, { decision: "APPROVE" })).status).toBe(404);
    expect((await call("POST", `/v1/approvals/${approvalId}/decision`, brokerA, { decision: "APPROVE" })).status).toBe(409); // own offer
    expect((await call("POST", `/v1/approvals/${approvalId}/decision`, managerA, { decision: "APPROVE" })).body.status).toBe("APPROVED");
  });

  it("submits, records the seller's answer, completes documents and closes only with verified evidence", async () => {
    expect((await call("POST", `/v1/offers/${offerId}/submit`, brokerA)).body.status).toBe("SUBMITTED");
    expect((await call("POST", `/v1/offers/${offerId}/response`, brokerA, { accepted: true })).status).toBe(201);
    expect((await call("POST", `/v1/opportunities/${opportunityId}/documentation/start`, brokerA)).status).toBe(204);
    expect((await call("POST", `/v1/opportunities/${opportunityId}/transfer/start`, brokerA)).status).toBe(409); // documents not verified

    const docs = (await call("GET", `/v1/opportunities/${opportunityId}/documents`, brokerA)).body as { code: string }[];
    for (const { code } of docs) for (const status of ["RECEIVED", "VERIFIED"]) await call("POST", `/v1/opportunities/${opportunityId}/documents/${code}`, brokerA, { status });
    expect((await call("POST", `/v1/opportunities/${opportunityId}/transfer/start`, brokerA)).status).toBe(204);

    expect((await call("POST", `/v1/opportunities/${opportunityId}/close`, brokerA, { evidenceRef: "just trust me" })).status).toBe(409);
    expect((await call("GET", `/v1/opportunities/${opportunityId}`, brokerA)).body.stage).toBe("TRANSFER_PENDING");
    expect((await call("POST", `/v1/opportunities/${opportunityId}/close`, brokerA, { evidenceRef: "MOCK-TITLE-654321" })).status).toBe(201);
    expect((await call("GET", `/v1/opportunities/${opportunityId}`, brokerA)).body.stage).toBe("CLOSED_WON");
  });
});
