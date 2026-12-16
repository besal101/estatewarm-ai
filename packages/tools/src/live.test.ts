import { describe, expect, it, vi } from "vitest";
import { EVAL_CASES } from "./eval-cases.js";
import { mockExtract, templateResponse, type ResponseFacts } from "./llm.js";
import { createCaller, createProviders, redact, type Fetch } from "./live.js";

// Contract tests: the real adapters against canned responses. No network, no keys.
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const completion = (content: unknown) => json({ choices: [{ message: { content: JSON.stringify(content) } }] });

const CONFIG = {
  LLM_PROVIDER: "openai",
  MAPS_PROVIDER: "google",
  OPENAI_API_KEY: "test-key",
  OPENAI_MODEL: "test-model",
  GOOGLE_MAPS_API_KEY: "maps-secret",
  LLM_DAILY_CALL_LIMIT: 100,
  MAPS_DAILY_CALL_LIMIT: 100,
  WEB_RESEARCH_PROVIDER: "mock",
  WEB_RESEARCH_DAILY_LIMIT: 10,
} as const;
const providers = (fetchFn: Fetch) => createProviders(CONFIG, fetchFn);

const FACTS: ResponseFacts = {
  outcome: "SHORTLIST",
  requirements: { intent: "BUY", location: "Dubai Hills", currency: "AED", mandatoryPreferences: [], version: 1 },
  shortlist: [{ id: "a", title: "Flat A", priceFils: 150_000_000, bedrooms: 2 }],
  unavailableSources: [],
  questions: [],
};

describe("evaluation set", () => {
  it.each(EVAL_CASES)("rules extract exactly: $text", ({ text, expected }) => {
    expect(mockExtract(text)).toEqual(expected);
  });
});

describe("openai adapter", () => {
  it("converts units, drops nulls and does not send contact details", async () => {
    const fetchFn = vi.fn<Fetch>(async () => completion({ intent: "BUY", location: null, maxBudgetAed: 1_500_000, radiusKm: 2 }));
    const patch = await providers(fetchFn).llm.extract("buy, max 1.5m, mail me a@b.com +971 50 123 4567");
    expect(patch).toEqual({ intent: "BUY", maxBudgetFils: 150_000_000, radiusMeters: 2000 });
    const sent = String(fetchFn.mock.calls[0]![1]!.body);
    expect(sent).not.toContain("a@b.com");
    expect(sent).not.toContain("4567");
  });

  it("falls back to rules on an HTTP error or invalid output", async () => {
    for (const bad of [json({}, 429), completion({ bedrooms: -3 })]) {
      const patch = await providers(async () => bad).llm.extract("2 bedrooms please");
      expect(patch).toEqual({ bedrooms: 2 });
    }
  });

  it("keeps code-written facts and rejects an opening that states figures", async () => {
    const template = templateResponse(FACTS);
    const good = await providers(async () => completion({ opening: "Here is what I found." })).llm.respond(FACTS);
    expect(good).toEqual({ ...template, text: `Here is what I found.\n${template.text}` });
    const lying = await providers(async () => completion({ opening: "Only AED 900,000!" })).llm.respond(FACTS);
    expect(lying).toEqual(template);
  });

  it("does not redact budgets", () => {
    expect(redact("budget 1500000 to 2,000,000")).toBe("budget 1500000 to 2,000,000");
  });
});

describe("google maps adapter", () => {
  const hit = (types: string[]) =>
    json({
      status: "OK",
      results: [{ place_id: "p1", formatted_address: "Dubai Hills - Dubai - UAE", types, geometry: { location: { lat: 25.1, lng: 55.24 } } }],
    });

  it("maps a result with provenance", async () => {
    const found = await providers(async () => hit(["neighborhood"])).maps.resolve("Dubai Hills");
    expect(found).toMatchObject({ name: "Dubai Hills", lon: 55.24, lat: 25.1, evidence: { source: "google-maps", sourceId: "p1" } });
  });

  it("does not accept a partial match such as the city centre for \"Dubai Hills\"", async () => {
    const city = json({
      status: "OK",
      results: [{ partial_match: true, place_id: "c", formatted_address: "Dubai - UAE", types: ["locality", "political"], geometry: { location: { lat: 25.2, lng: 55.27 } } }],
    });
    expect(await providers(async () => city).maps.resolve("Dubai Hills")).toBeNull();
  });

  it("returns null instead of guessing", async () => {
    for (const response of [json({ status: "ZERO_RESULTS", results: [] }), hit(["country", "political"])]) {
      expect(await providers(async () => response).maps.resolve("zzzz")).toBeNull();
    }
  });

  it("fails without leaking the key", async () => {
    const maps = providers(async (url) => { throw new Error(`cannot reach ${String(url)}`); }).maps;
    await expect(maps.resolve("x")).rejects.toThrow(/^google-maps request failed \(network-error\)$/);
    await expect(providers(async () => json({ status: "REQUEST_DENIED" })).maps.resolve("x")).rejects.toThrow("REQUEST_DENIED");
  });
});

describe("quota", () => {
  it("stops calling once the daily limit is reached", async () => {
    const fetchFn = vi.fn<Fetch>(async () => json({}));
    const call = createCaller("test", 1, 1000, fetchFn);
    await call("https://example.test");
    await expect(call("https://example.test")).rejects.toThrow("quota");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

describe("research specialists", () => {
  const input = {
    source: "inventory", question: "More space. Contact me at buyer@example.org", intent: "BUY",
    observations: [{ priceAed: 1250000, bedrooms: 1, areaSqft: 780 }],
  } as const;

  it("uses the chat quota, redacts buyer contact information and restricts the focus to this source", async () => {
    const fetchFn = vi.fn<Fetch>(async () => completion({ focus: "space" }));
    const { specialist } = createProviders({ ...CONFIG, CHAT_AGENT: "openai", CHAT_AGENT_DAILY_LIMIT: 2 }, fetchFn);
    const request = { ...input, observations: [...input.observations] };
    expect(await specialist!(request)).toBe("space");
    const body = String(fetchFn.mock.calls[0]![1]!.body);
    expect(body).not.toContain("buyer@example.org");
    expect(body).toContain("780");
    await expect(specialist!({ ...request, source: "geo" })).rejects.toThrow("Invalid specialist");
    await expect(specialist!(request)).rejects.toThrow("quota");
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(providers(fetchFn).specialist).toBeUndefined();
  });
});
