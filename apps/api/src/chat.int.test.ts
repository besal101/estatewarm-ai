import "reflect-metadata";
import { createInventorySource } from "@estateswarm/agents";
import { RUN_QUEUE, type RunJob } from "@estateswarm/contracts";
import { createPool, getVoiceContext, withTenant, migrate, seed } from "@estateswarm/db";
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
const send = (conversationId: string, text: string, key: string = crypto.randomUUID()) =>
  call("POST", `/v1/conversations/${conversationId}/messages`, customerA, { text }, { "idempotency-key": key });

interface SseEvent { id: number; type: string; data: { sequence: number; type: string; payload: Record<string, unknown> } }

// Reads the whole SSE stream (it ends at run.completed / run.failed) and parses it.
async function readEvents(runId: string, token = customerA, lastEventId?: number): Promise<SseEvent[]> {
  const res = await fetch(`${base}/v1/runs/${runId}/events`, {
    headers: { authorization: `Bearer ${token}`, ...(lastEventId ? { "last-event-id": String(lastEventId) } : {}) },
  });
  expect(res.headers.get("content-type")).toContain("text/event-stream");
  const text = await res.text();
  return text
    .split("\n\n")
    .filter((block) => block.trim())
    .map((block) => {
      const field = (name: string) => block.split("\n").find((l) => l.startsWith(`${name}: `))!.slice(name.length + 2);
      return { id: Number(field("id")), type: field("event"), data: JSON.parse(field("data")) };
    });
}

describe("customer chat, end to end", () => {
  let conversationId: string;
  let firstRunId: string;

  it("creates a conversation (customers only)", async () => {
    expect((await call("POST", "/v1/conversations", brokerA)).status).toBe(403);
    const res = await call("POST", "/v1/conversations", customerA);
    expect(res.status).toBe(201);
    conversationId = res.body.conversationId;
  });

  it("requires an Idempotency-Key", async () => {
    const res = await call("POST", `/v1/conversations/${conversationId}/messages`, customerA, { text: "hi" });
    expect(res.status).toBe(400);
  });

  it("enquiry: 202, live progress events in order, then a shortlist", async () => {
    const res = await send(conversationId, "I want to buy near Dubai Hills for AED 1–2 million.", "enquiry-1");
    expect(res.status).toBe(202);
    firstRunId = res.body.runId;

    const events = await readEvents(firstRunId);
    expect(events.map((e) => e.id)).toEqual(events.map((_, i) => i + 1)); // 1, 2, 3... no gaps, no repeats
    const types = events.map((e) => e.type);
    expect(types[0]).toBe("run.started");
    expect(types).toEqual(expect.arrayContaining(["task.started", "task.completed", "shortlist.ready", "response.ready"]));
    expect(types.at(-1)).toBe("run.completed");
    expect(JSON.stringify(events)).not.toMatch(/priceFils|title|email|sourceId|agentFellBack/i); // progress events carry no listing or personal data

    const run = await call("GET", `/v1/runs/${firstRunId}`, customerA);
    expect(run.body).toMatchObject({ status: "COMPLETED", outcome: "SHORTLIST" });
    expect(run.body.recommendations).toHaveLength(4);
    expect(run.body.recommendations[0].listing.title).toBe("1BR apartment, park view");
    expect(run.body.steps).toEqual(expect.arrayContaining([
      expect.objectContaining({ agent: "rank", summary: { matched: 4 } }),
      expect.objectContaining({ agent: "market", summary: { comparables: 2, insight: { focus: "unitPrice", mode: "rules" } } }),
    ]));
    expect(JSON.stringify(run.body.steps)).not.toMatch(/agentFellBack|location|cited|sourceId|errorCode|runId/);
    expect(events.find((e) => e.data.payload.agent === "geo" && e.type === "task.completed")?.data.payload.step)
      .toMatchObject({ agent: "geo", summary: { found: 4 } });
    expect(run.body.tasks).toBeUndefined(); // agent traces are for staff
  });

  it("reconnect with Last-Event-ID resumes after that event", async () => {
    const all = await readEvents(firstRunId);
    const resumed = await readEvents(firstRunId, customerA, 3);
    expect(resumed.map((e) => e.id)).toEqual(all.slice(3).map((e) => e.id));
  });

  it("a replayed request does not create a second message or run", async () => {
    const again = await send(conversationId, "I want to buy near Dubai Hills for AED 1–2 million.", "enquiry-1");
    expect(again.status).toBe(202);
    expect(again.body).toMatchObject({ runId: firstRunId, duplicate: true });
  });

  it("follow-up narrows the search", async () => {
    const res = await send(conversationId, "2 bedrooms please");
    await readEvents(res.body.runId);
    const run = await call("GET", `/v1/runs/${res.body.runId}`, customerA);
    expect(run.body.recommendations.length).toBeGreaterThan(0);
    expect(run.body.recommendations.every((r: { listing: { bedrooms: number } }) => r.listing.bedrooms === 2)).toBe(true);
  });

  it("revised budget from the preferences form", async () => {
    const res = await call("POST", `/v1/conversations/${conversationId}/preferences`, customerA, { patch: { maxBudgetFils: 1_950_000_00 } }, { "idempotency-key": crypto.randomUUID() });
    expect(res.status).toBe(202);
    await readEvents(res.body.runId);
    const run = await call("GET", `/v1/runs/${res.body.runId}`, customerA);
    expect(run.body.recommendations.map((r: { listing: { title: string } }) => r.listing.title)).toEqual(["2BR apartment, near mall"]);

    const state = await call("GET", `/v1/conversations/${conversationId}`, customerA);
    expect(state.body.requirements).toMatchObject({ maxBudgetFils: 1_950_000_00, bedrooms: 2, version: 3 });
    expect(state.body.latestCompletedRunId).toBe(res.body.runId);
  });

  it("rejects unknown preference fields", async () => {
    const res = await call("POST", `/v1/conversations/${conversationId}/preferences`, customerA, { patch: { tenantId: TENANT_B } }, { "idempotency-key": crypto.randomUUID() });
    expect(res.status).toBe(400);
  });

  it("the conversation has each message exactly once", async () => {
    const { body } = await call("GET", `/v1/conversations/${conversationId}/messages`, customerA);
    expect(body.map((m: { role: string }) => m.role)).toEqual(["USER", "ASSISTANT", "USER", "ASSISTANT", "USER", "ASSISTANT"]);
    expect(new Set(body.map((m: { id: string }) => m.id)).size).toBe(6);
    expect(body[4].content).toBe("Updated preferences: max budget AED 1,950,000");
  });

  it("broker sees the opportunity with agent traces; customers cannot open the dashboard", async () => {
    expect((await call("GET", "/v1/opportunities", customerA)).status).toBe(403);
    const list = await call("GET", "/v1/opportunities", brokerA);
    const item = list.body.find((o: { conversationId: string }) => o.conversationId === conversationId);
    expect(item).toMatchObject({ customerName: "Demo Customer A", lastRun: { status: "COMPLETED" } });

    const detail = await call("GET", `/v1/opportunities/${item.id}`, brokerA);
    expect(detail.body.requirementsHistory.map((h: { version: number }) => h.version)).toEqual([3, 2, 1]);
    expect(detail.body.runs).toHaveLength(3);
    expect(detail.body.runs[0].tasks.map((t: { agent: string }) => t.agent)).toEqual(
      expect.arrayContaining(["requirements", "supervisor", "inventory", "geo", "market", "consultant"]),
    );
    expect(detail.body.messages).toHaveLength(6);
    expect((await call("POST", `/v1/conversations/${conversationId}/messages`, brokerA, { text: "hi" }, { "idempotency-key": "b" })).status).toBe(403);
  });

  it("another tenant cannot see the conversation, run or event stream", async () => {
    expect((await call("GET", `/v1/conversations/${conversationId}`, brokerB)).status).toBe(404);
    expect((await call("GET", `/v1/conversations/${conversationId}/messages`, brokerB)).status).toBe(404);
    expect((await call("GET", `/v1/runs/${firstRunId}`, brokerB)).status).toBe(404);
    const sse = await fetch(`${base}/v1/runs/${firstRunId}/events`, { headers: { authorization: `Bearer ${brokerB}` } });
    expect(sse.status).toBe(404);
    expect((await call("GET", "/v1/conversations", brokerB)).body.find((c: { id: string }) => c.id === conversationId)).toBeUndefined();
  });
});

describe("dev login", () => {
  it("returns a working token for a seeded user and rejects unknown emails", async () => {
    const res = await fetch(`${base}/v1/dev/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "broker-a@example.test" }) });
    const { token, role } = await res.json();
    expect(role).toBe("BROKER");
    expect((await call("GET", "/v1/opportunities", token)).status).toBe(200);
    const bad = await fetch(`${base}/v1/dev/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "nobody@example.test" }) });
    expect(bad.status).toBe(401);
  });
});

describe("voice preview boundary", () => {
  it("does read-only parallel research, isolates buyers and respects takeover", async () => {
    const { conversationId, opportunityId } = (await call("POST", "/v1/conversations", customerA)).body;
    const path = "/v1/conversations/" + conversationId;
    const partial = (text: string, auth = customerA) => call("POST", path + "/voice/preview", auth, { text });
    const initial = (await call("GET", path, customerA)).body;
    const owner = "a0000000-0000-4000-8000-000000000202";
    expect(await withTenant(pool, TENANT_B, (db) => getVoiceContext(db, TENANT_B, conversationId, owner))).toBeNull();
    expect(await withTenant(pool, TENANT_A, (db) => getVoiceContext(db, TENANT_A, conversationId, crypto.randomUUID()))).toBeNull();
    expect((await partial("buy", brokerA)).status).toBe(403);
    expect((await partial("buy", brokerB)).status).toBe(403);
    expect((await call("POST", "/v1/conversations/" + crypto.randomUUID() + "/voice/preview", customerA, {text:""})).status).toBe(404);
    expect((await partial("x".repeat(2001))).status).toBe(400);
    expect((await call("POST", path + "/voice/session", customerA, {})).status).toBe(400);
    expect((await call("GET", path + "/voice", customerA)).body.enabled).toBe(false);
    expect((await call("POST", path + "/voice/session", customerA, {consent:true})).status).toBe(503);
    expect((await partial("")).body.outcome).toBe("NEED_DETAILS");
    const text = "Buy near Dubai Hills under two million with a mortgage at five percent over twenty five years. Expect rent of AED 90,000 a year.";
    const preview = await partial(text);
    expect(preview.status).toBe(201);
    expect(preview.body.matches).toHaveLength(3);
    expect(preview.body.steps.map((s: {agent:string}) => s.agent).sort()).toEqual(["finance", "geo", "inventory", "investment", "market", "rank", "requirements", "sales", "supervisor"]);
    expect(preview.body.steps).toEqual(expect.arrayContaining([
      expect.objectContaining({agent:"finance", summary: expect.objectContaining({action:"estimate"})}),
      expect.objectContaining({agent:"investment", summary: expect.objectContaining({action:"yield"})}),
    ]));
    expect((await call("GET", path, customerA)).body).toEqual(initial);
    expect((await call("GET", path + "/messages", customerA)).body).toHaveLength(0);
    const posted = await call("POST", path + "/messages", customerA, {text,source:"voice"}, {"idempotency-key":"call-1"});
    await readEvents(posted.body.runId);
    const messages = (await call("GET", path + "/messages", customerA)).body;
    expect(messages).toHaveLength(2);
    expect(messages[1].content).toMatch(/Estimated monthly payments/);
    expect(messages[1].content).toMatch(/gross yield/);
    const speak = (body: unknown, token = customerA) => call("POST", path + "/voice/speech", token, body);
    const request = { runId: posted.body.runId };
    expect((await speak({ ...request, text: "arbitrary speech" })).status).toBe(400);
    expect((await speak(request, brokerA)).status).toBe(403);
    expect((await speak({runId: crypto.randomUUID()})).status).toBe(404);
    expect((await speak(request)).status).toBe(503);
    expect((await partial("")).body.matches).toEqual(preview.body.matches);
    expect((await call("POST", "/v1/opportunities/" + opportunityId + "/takeover", brokerA)).status).toBe(204);
    expect((await partial("buy")).status).toBe(409);
    expect((await speak(request)).status).toBe(409);
    expect((await call("POST", path + "/voice/session", customerA, {consent:true})).status).toBe(409);
  });
});
