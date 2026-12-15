import { describe, expect, it } from "vitest";
import { loadConfig } from "./index.js";

const valid = {
  DATABASE_URL: "postgresql://estate:pw@localhost:5432/estateswarm",
  REDIS_URL: "redis://localhost:6379",
  AUTH_SECRET: "test-only-secret-at-least-32-characters",
};

describe("loadConfig", () => {
  it("applies safe defaults", () => {
    const config = loadConfig(valid);
    expect(config.API_PORT).toBe(4000);
    expect(config.DEFAULT_RADIUS_METERS).toBe(5000);
    expect(config.LLM_PROVIDER).toBe("mock");
    expect(config.LIVE_COMMUNICATIONS_ENABLED).toBe("false");
  });

  it("rejects a missing DATABASE_URL", () => {
    expect(() => loadConfig({ REDIS_URL: valid.REDIS_URL })).toThrow();
  });

  it("rejects a short AUTH_SECRET", () => {
    expect(() => loadConfig({ ...valid, AUTH_SECRET: "short" })).toThrow(/AUTH_SECRET/);
  });

  it("requires credentials before a real provider can be selected", () => {
    expect(() => loadConfig({ ...valid, LLM_PROVIDER: "openai", OPENAI_API_KEY: "k" })).toThrow(/OPENAI_MODEL/);
    expect(() => loadConfig({ ...valid, MAPS_PROVIDER: "google", GOOGLE_MAPS_API_KEY: "" })).toThrow(/GOOGLE_MAPS_API_KEY/);
  });

  it("refuses to enable live communications", () => {
    expect(() => loadConfig({ ...valid, LIVE_COMMUNICATIONS_ENABLED: "true" })).toThrow();
  });
});
