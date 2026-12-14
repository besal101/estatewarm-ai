import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { createPool, migrate, seed } from "@estateswarm/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "./app.module.js";
import { signToken } from "./auth/token.js";

// Real HTTP requests against the real Nest app and the real database.
const TENANT_A = "a0000000-0000-4000-8000-000000000001";
const TENANT_B = "b0000000-0000-4000-8000-000000000001";
const BROKER_A = "a0000000-0000-4000-8000-000000000201";
const BROKER_B = "b0000000-0000-4000-8000-000000000201";

let app: INestApplication;
let baseUrl: string;
let listingOfA: string;
let listingOfB: string;
const secret = process.env.AUTH_SECRET!;
const tokenA = signToken({ userId: BROKER_A, tenantId: TENANT_A }, secret);
const tokenB = signToken({ userId: BROKER_B, tenantId: TENANT_B }, secret);

beforeAll(async () => {
  const pool = createPool(process.env.DATABASE_URL!);
  await migrate(pool);
  await seed(pool);
  const ids = await pool.query("SELECT tenant_id, min(id::text) AS id FROM listings GROUP BY tenant_id");
  listingOfA = ids.rows.find((r) => r.tenant_id === TENANT_A).id;
  listingOfB = ids.rows.find((r) => r.tenant_id === TENANT_B).id;
  await pool.end();

  app = await NestFactory.create(AppModule, { logger: false });
  await app.listen(0); // any free port
  baseUrl = (await app.getUrl()).replace("[::1]", "localhost");
});
afterAll(() => app.close());

const get = (path: string, token?: string) =>
  fetch(baseUrl + path, { headers: token ? { authorization: `Bearer ${token}` } : {} });

describe("authentication", () => {
  it("rejects requests without a token", async () => {
    expect((await get("/v1/listings?location=Dubai Hills")).status).toBe(401);
  });

  it("rejects a token for a tenant the user is not a member of", async () => {
    const wrongTenant = signToken({ userId: BROKER_A, tenantId: TENANT_B }, secret);
    expect((await get("/v1/listings?location=Dubai Hills", wrongTenant)).status).toBe(401);
  });

  it("rejects a token signed with another secret", async () => {
    const forged = signToken({ userId: BROKER_A, tenantId: TENANT_A }, "attacker-secret-attacker-secret-1234");
    expect((await get("/v1/listings?location=Dubai Hills", forged)).status).toBe(401);
  });
});

describe("GET /v1/listings", () => {
  it("runs the Dubai Hills AED 1-2M search with an assumed 5 km radius", async () => {
    const res = await get("/v1/listings?location=dubai hills&minBudgetFils=100000000&maxBudgetFils=200000000", tokenA);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.radiusMeters).toBe(5000);
    expect(body.radiusAssumed).toBe(true);
    expect(body.location).toMatchObject({ name: "Dubai Hills", evidence: { source: "mock-maps" } });
    expect(body.listings).toHaveLength(4);
    expect(body.listings.every((l: { status: string }) => l.status === "AVAILABLE")).toBe(true);
  });

  it("marks an explicit radius as not assumed", async () => {
    const body = await (await get("/v1/listings?location=Dubai Hills&radiusMeters=1000", tokenA)).json();
    expect(body.radiusAssumed).toBe(false);
  });

  it("returns 400 for invalid input and 422 for an unknown place", async () => {
    expect((await get("/v1/listings?location=Dubai Hills&minBudgetFils=5&maxBudgetFils=1", tokenA)).status).toBe(400);
    expect((await get("/v1/listings?location=Dubai Hills&radiusMeters=-1", tokenA)).status).toBe(400);
    expect((await get("/v1/listings?location=Nowhere", tokenA)).status).toBe(422);
  });
});

describe("GET /v1/listings/:id", () => {
  it("returns the tenant's own listing", async () => {
    expect((await get(`/v1/listings/${listingOfA}`, tokenA)).status).toBe(200);
  });

  it("answers 404 for another tenant's listing (same as a missing one)", async () => {
    expect((await get(`/v1/listings/${listingOfB}`, tokenA)).status).toBe(404);
    expect((await get(`/v1/listings/${listingOfA}`, tokenB)).status).toBe(404);
    expect((await get(`/v1/listings/${crypto.randomUUID()}`, tokenA)).status).toBe(404);
    expect((await get("/v1/listings/not-a-uuid", tokenA)).status).toBe(404);
  });
});
