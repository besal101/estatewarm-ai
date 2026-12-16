import type { AgentContext, Listing, Requirements, RequirementsDraft } from "@estateswarm/contracts";
import { mockLlmProvider, type LlmProvider, type ResponseFacts } from "@estateswarm/tools";
import { describe, expect, it } from "vitest";
import { consultantAgent, decideFacts } from "./consultant.js";
import { analyzeSource } from "./insights.js";
import { rankListings } from "./ranking.js";
import { updateRequirements } from "./requirements.js";
import { planTasks } from "./supervisor.js";
import { AgentError, runTask, type TaskResult } from "./task.js";

const NOW = new Date("2026-06-01T00:00:00Z");
const EMPTY: RequirementsDraft = { currency: "AED", mandatoryPreferences: [], version: 0 };
const REQ: Requirements = {
  intent: "BUY",
  location: "Dubai Hills",
  minBudgetFils: 1_000_000_00,
  maxBudgetFils: 2_000_000_00,
  radiusMeters: 5000,
  radiusAssumed: true,
  currency: "AED",
  mandatoryPreferences: [],
  version: 1,
};
const LOCATION = { name: "Dubai Hills", lon: 55.2433, lat: 25.1003, evidence: { source: "mock-maps", sourceId: "dh", observedAt: NOW.toISOString() } };

const listing = (id: string, over: Partial<Listing> = {}): Listing => ({
  id,
  title: `Listing ${id}`,
  communityName: "Dubai Hills",
  priceFils: 1_500_000_00,
  purpose: "SALE",
  status: "AVAILABLE",
  bedrooms: 2,
  propertyType: "APARTMENT",
  areaSqft: 1000,
  lon: 55.2433,
  lat: 25.1048,
  verifiedAt: NOW.toISOString(),
  sourceRef: "test",
  distanceMeters: 500,
  ...over,
});

describe("updateRequirements", () => {
  it("first message: extracts, assumes a 5 km radius, version 1", async () => {
    const { requirements, changed } = await updateRequirements(mockLlmProvider, EMPTY, "I want to buy near Dubai Hills for AED 1–2 million.", 5000);
    expect(changed).toBe(true);
    expect(requirements).toMatchObject({ intent: "BUY", location: "Dubai Hills", radiusMeters: 5000, radiusAssumed: true, version: 1 });
    expect(requirements.bedrooms).toBeUndefined();
    expect(requirements.purpose).toBeUndefined();
  });

  it("does not bump the version when nothing changed", async () => {
    const { requirements, changed } = await updateRequirements(mockLlmProvider, { ...REQ }, "thanks!", 5000);
    expect(changed).toBe(false);
    expect(requirements.version).toBe(1);
  });

  it("applies a budget change and bumps the version", async () => {
    const { requirements } = await updateRequirements(mockLlmProvider, { ...REQ }, "change max budget to 1.5M", 5000);
    expect(requirements).toMatchObject({ minBudgetFils: 1_000_000_00, maxBudgetFils: 1_500_000_00, version: 2 });
  });

  it("drops the old minimum when a new maximum is below it", async () => {
    const { requirements } = await updateRequirements(mockLlmProvider, { ...REQ }, "max budget 800k", 5000);
    expect(requirements.minBudgetFils).toBeUndefined();
    expect(requirements.maxBudgetFils).toBe(800_000_00);
  });

  it("marks an explicit radius as not assumed", async () => {
    const { requirements } = await updateRequirements(mockLlmProvider, { ...REQ }, "within 2 km", 5000);
    expect(requirements).toMatchObject({ radiusMeters: 2000, radiusAssumed: false });
  });

  it("rejects invalid LLM output instead of storing it", async () => {
    const badLlm: LlmProvider = { ...mockLlmProvider, extract: async () => ({ bedrooms: -3 }) };
    await expect(updateRequirements(badLlm, EMPTY, "x", 5000)).rejects.toThrow();
  });
});

describe("planTasks (supervisor)", () => {
  it("always includes all three research sources for a buyer or renter", () => {
    for (const intent of ["BUY", "RENT"] as const) {
      expect(planTasks({ ...REQ, intent })).toEqual(["inventory", "geo", "market"]);
    }
  });

  it("plans nothing without a location or a buy/rent intent", async () => {
    expect(planTasks({ ...EMPTY, intent: "BUY" })).toEqual([]);
    expect(planTasks({ ...REQ, intent: "SELL" })).toEqual([]);
  });
});

describe("research specialists", () => {
  it("uses a grounded default when the model stalls or returns a different source's focus", async () => {
    const stalled = await analyzeSource(() => new Promise(() => {}), "inventory", "help", REQ, [listing("a")], 10);
    expect(stalled).toEqual({ focus: "budget", mode: "fallback" });
    const wrong = await analyzeSource(async () => "budget", "geo", "help", REQ, [listing("a")], 50);
    expect(wrong).toEqual({ focus: "distance", mode: "fallback" });
  });
});

describe("runTask", () => {
  const ctx: AgentContext = {
    tenantId: crypto.randomUUID(),
    opportunityId: crypto.randomUUID(),
    runId: crypto.randomUUID(),
    requirementsVersion: 1,
    deadline: NOW.toISOString(),
  };

  it("turns a slow task into a TIMEOUT failure", async () => {
    const result = await runTask(ctx, "market", 20, () => new Promise(() => {}));
    expect(result).toMatchObject({ status: "FAILED", errorCode: "TIMEOUT", evidence: [] });
  });

  it("keeps AgentError codes and hides other error messages", async () => {
    expect((await runTask(ctx, "geo", 100, async () => { throw new AgentError("LOCATION_UNRESOLVED"); })).errorCode).toBe("LOCATION_UNRESOLVED");
    const hidden = await runTask(ctx, "geo", 100, async () => { throw new Error("password=hunter2"); });
    expect(hidden.errorCode).toBe("INTERNAL_ERROR");
    expect(JSON.stringify(hidden)).not.toContain("hunter2");
  });
});

describe("rankListings", () => {
  const rank = (candidates: Listing[], extra: Partial<Parameters<typeof rankListings>[0]> = {}) =>
    rankListings({ candidates, requirements: REQ, location: LOCATION, now: NOW, ...extra });

  it("applies hard filters", () => {
    const kept = rank([
      listing("ok"),
      listing("sold", { status: "SOLD" }),
      listing("unverified", { verifiedAt: null }),
      listing("rent", { purpose: "RENT" }),
      listing("too-expensive", { priceFils: 2_000_000_01 }),
      listing("too-far", { distanceMeters: 5001 }),
    ]);
    expect(kept.map((r) => r.listing.id)).toEqual(["ok"]);
  });

  it("deduplicates and fills in distance for listings found without it", () => {
    const ranked = rank([listing("a", { distanceMeters: undefined }), listing("a")]);
    expect(ranked).toHaveLength(1);
    expect(ranked[0]!.listing.distanceMeters).toBe(500);
  });

  it("prefers closer and cheaper listings", () => {
    const ranked = rank([listing("far", { distanceMeters: 4000 }), listing("near", { distanceMeters: 200 })]);
    expect(ranked.map((r) => r.listing.id)).toEqual(["near", "far"]);
  });

  it("leaves out components without evidence and reports coverage", () => {
    const [noMarket] = rank([listing("a")]);
    expect(noMarket!.components.marketValue).toBeUndefined();
    expect(noMarket!.coverage).toBe(0.65); // budget .3 + proximity .3 + freshness .05

    const comparable = { externalId: "c", description: "", priceFils: 1_500_000_00, bedrooms: 2, areaSqft: 1000, lon: 55.24, lat: 25.1, evidence: { source: "mock-market", sourceId: "c", observedAt: NOW.toISOString() } };
    const [withMarket] = rank([listing("a")], { comparables: [comparable] });
    expect(withMarket!.components.marketValue).toBe(0.5); // same price per sqft as the market
    expect(withMarket!.coverage).toBe(0.85);
    expect(withMarket!.evidence.map((e) => e.source)).toEqual(["internal-inventory", "mock-maps", "mock-market"]);
  });

  it("does not invent a distance when there is no location", () => {
    const [r] = rank([listing("a", { distanceMeters: undefined })], { location: undefined });
    expect(r!.listing.distanceMeters).toBeUndefined();
    expect(r!.components.proximity).toBeUndefined();
  });

  it("breaks ties by id", () => {
    expect(rank([listing("b"), listing("a")]).map((r) => r.listing.id)).toEqual(["a", "b"]);
  });
});

describe("consultant", () => {
  const ok = (agent: string): TaskResult => ({ agent, runId: "r", taskId: "t", requirementsVersion: 1, status: "SUCCESS", evidence: [], durationMs: 1 });
  const failed = (agent: string): TaskResult => ({ ...ok(agent), status: "FAILED", errorCode: "TIMEOUT" });

  it("separates 'search failed' from 'no matches'", () => {
    expect(decideFacts(REQ, ["inventory", "geo"], [failed("inventory"), failed("geo")], []).outcome).toBe("SEARCH_FAILED");
    expect(decideFacts(REQ, ["inventory", "geo"], [ok("inventory"), failed("geo")], []).outcome).toBe("NO_MATCHES");
  });

  it("discloses failed sources and asks at most two questions", () => {
    const facts = decideFacts(REQ, ["inventory", "market"], [ok("inventory"), failed("market")], []);
    expect(facts.unavailableSources).toEqual(["market comparables"]);
    expect(facts.questions).toHaveLength(2);
  });

  it("replaces a reply that cites a listing not in the shortlist", async () => {
    const facts: ResponseFacts = { outcome: "SHORTLIST", requirements: REQ, shortlist: [{ id: "real", title: "Real", priceFils: 1, bedrooms: 1 }], unavailableSources: [], questions: [] };
    const lyingLlm: LlmProvider = { ...mockLlmProvider, respond: async () => ({ text: "Buy the penthouse!", citedListingIds: ["invented"] }) };
    const reply = await consultantAgent(lyingLlm, facts);
    expect(reply.grounded).toBe(false);
    expect(reply.citedListingIds).toEqual(["real"]);
    expect(reply.text).not.toContain("penthouse");
  });
});
