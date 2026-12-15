import { describe, expect, it } from "vitest";
import { EVAL_CASES } from "./eval-cases.js";
import { haversineMeters } from "./geo.js";
import { createCaller, googleMapsProvider, openAiLlmProvider } from "./live.js";

// Opt-in only (`pnpm test:smoke`): these calls are real and billed. Skipped without credentials.
const { OPENAI_API_KEY, OPENAI_MODEL, GOOGLE_MAPS_API_KEY } = process.env;

describe.skipIf(!OPENAI_API_KEY || !OPENAI_MODEL)("openai (live)", () => {
  it("passes the labeled evaluation set", async () => {
    let calls = 0;
    const call = createCaller("openai", EVAL_CASES.length, 20_000);
    const llm = openAiLlmProvider(OPENAI_API_KEY!, OPENAI_MODEL!, async (url, init) => {
      const body = await call(url, init);
      calls += 1; // counted so a silent fallback to rules cannot pass this test
      return body;
    });
    for (const { text, expected } of EVAL_CASES) expect.soft(await llm.extract(text), text).toEqual(expected);
    expect(calls).toBe(EVAL_CASES.length);
  }, 120_000);
});

describe.skipIf(!GOOGLE_MAPS_API_KEY)("google maps (live)", () => {
  it("never resolves a vague name to the wrong place, and rejects nonsense", async () => {
    const maps = googleMapsProvider(GOOGLE_MAPS_API_KEY!, createCaller("google-maps", 3, 10_000));
    // Google answers "Dubai Hills" with the city centre (a partial match); that must not be accepted.
    const vague = await maps.resolve("Dubai Hills");
    if (vague) expect(haversineMeters(vague, { lon: 55.2433, lat: 25.1003 })).toBeLessThan(5000);
    const estate = await maps.resolve("Dubai Hills Estate");
    expect(estate).not.toBeNull();
    expect(haversineMeters(estate!, { lon: 55.2433, lat: 25.1003 })).toBeLessThan(5000);
    expect(await maps.resolve("qzxv nowhere 9981")).toBeNull();
  }, 30_000);
});
