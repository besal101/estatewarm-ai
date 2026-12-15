import { describe, expect, it } from "vitest";
import { createProviders } from "./live.js";
import { cleanWebAnswer } from "./webresearch.js";

describe("cleanWebAnswer", () => {
  it("removes links and markdown from the summary and keeps only distinct https sources", () => {
    const a = cleanWebAnswer("**Prices** rose, see [report](https://evil.test/x) and https://bad.test now.\nSecond line.", [
      { title: "A", url: "https://a.example/one" },
      { title: "dup", url: "https://a.example/one" },
      { title: "http only", url: "http://insecure.example" },
      { title: "javascript", url: "javascript:alert(1)" },
      { title: "", url: "https://b.example/two" },
    ]);
    expect(a.summary).toBe("Prices rose, see report and  now. Second line.");
    expect(a.sources).toEqual([
      { title: "A", url: "https://a.example/one" },
      { title: "b.example", url: "https://b.example/two" },
    ]);
  });
});

const config = {
  LLM_PROVIDER: "mock",
  MAPS_PROVIDER: "mock",
  LLM_DAILY_CALL_LIMIT: 5,
  MAPS_DAILY_CALL_LIMIT: 5,
  WEB_RESEARCH_PROVIDER: "openai",
  WEB_RESEARCH_DAILY_LIMIT: 2,
  OPENAI_API_KEY: "sk-test-secret",
  OPENAI_MODEL: "m",
} as const;

const reply = (body: unknown) => (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch;

describe("openAiWebResearchProvider", () => {
  it("returns a cited answer, sends the question redacted, and never sends the key in the body", async () => {
    let sent = "";
    const fetchFn = (async (_url: string, init: RequestInit) => {
      sent = String(init.body);
      return new Response(JSON.stringify({ output: [{ type: "web_search_call" }, { type: "message", content: [{ type: "output_text", text: "Views differ.", annotations: [{ type: "url_citation", url: "https://news.example/a", title: "News" }] }] }] }), { status: 200 });
    }) as typeof fetch;
    const { web } = createProviders(config, fetchFn);
    const answer = await web.answer("Is it good? call me on +971501234567 or a@b.com", "Dubai");
    expect(answer).toEqual({ summary: "Views differ.", sources: [{ title: "News", url: "https://news.example/a" }] });
    expect(sent).toContain("[phone]");
    expect(sent).toContain("[email]");
    expect(sent).not.toContain("sk-test-secret");
    expect(sent).toContain("web_search");
  });

  it("refuses an answer with no sources, and stops at the daily limit", async () => {
    const noSources = reply({ output: [{ type: "message", content: [{ type: "output_text", text: "Trust me.", annotations: [] }] }] });
    const { web } = createProviders(config, noSources);
    await expect(web.answer("q", undefined)).rejects.toThrow("no cited answer");
    await expect(web.answer("q", undefined)).rejects.toThrow("no cited answer");
    await expect(web.answer("q", undefined)).rejects.toThrow("daily quota");
  });
});
