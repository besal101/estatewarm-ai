import { describe, expect, it } from "vitest";
import { z } from "zod";
import { agentResultSchema, RequirementsSchema } from "./index.js";

describe("RequirementsSchema", () => {
  it("accepts the Dubai Hills example and leaves unknowns unset", () => {
    const r = RequirementsSchema.parse({
      intent: "BUY",
      location: "Dubai Hills",
      minBudgetFils: 1_000_000_00,
      maxBudgetFils: 2_000_000_00,
      currency: "AED",
      radiusMeters: 5000,
      radiusAssumed: true,
      mandatoryPreferences: [],
      version: 1,
    });
    expect(r.bedrooms).toBeUndefined();
    expect(r.purpose).toBeUndefined();
  });

  it("rejects min budget above max budget", () => {
    const result = RequirementsSchema.safeParse({
      intent: "BUY",
      location: "Dubai Hills",
      minBudgetFils: 3,
      maxBudgetFils: 2,
      currency: "AED",
      mandatoryPreferences: [],
      version: 1,
    });
    expect(result.success).toBe(false);
  });

  it("rejects fractional fils", () => {
    const result = RequirementsSchema.safeParse({
      intent: "BUY",
      location: "x",
      maxBudgetFils: 1.5,
      currency: "AED",
      mandatoryPreferences: [],
      version: 1,
    });
    expect(result.success).toBe(false);
  });
});

describe("agentResultSchema", () => {
  it("validates typed data inside the envelope", () => {
    const schema = agentResultSchema(z.object({ count: z.number() }));
    const base = {
      runId: crypto.randomUUID(),
      taskId: crypto.randomUUID(),
      requirementsVersion: 1,
      status: "SUCCESS",
      evidence: [],
      durationMs: 12,
    };
    expect(schema.safeParse({ ...base, data: { count: 3 } }).success).toBe(true);
    expect(schema.safeParse({ ...base, data: { count: "3" } }).success).toBe(false);
  });
});
