import { describe, expect, it } from "vitest";
import type { AgentTool } from "./agent.js";
import { createProviders } from "./live.js";
import { PERSONAS, personaFor, personaLabel, personaPrompt } from "./personas.js";

describe("personas", () => {
  it("picks who answers, and always labels the speaker as an AI", () => {
    expect(personaFor("SEARCH").name).toBe("Priya");
    expect(personaFor("MORTGAGE").name).toBe("Priya");
    expect(personaFor("MARKET_OPINION", "INVESTMENT").name).toBe("Rajan");
    expect(personaFor("MARKET_OPINION", "RESIDENCE").name).toBe("Nadia");
    expect(personaLabel(PERSONAS["market-analyst"])).toBe("Nadia, Market Analyst (AI assistant)");
  });

  it("sends the persona's voice to the model, for the opening line and for web research", async () => {
    const bodies: string[] = [];
    const fetchFn = (async (_u: string, init: RequestInit) => {
      bodies.push(String(init.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ opening: "Happy to help." }) } }] }), { status: 200 });
    }) as typeof fetch;
    const { llm } = createProviders(
      { LLM_PROVIDER: "openai", MAPS_PROVIDER: "mock", OPENAI_API_KEY: "k", OPENAI_MODEL: "m", LLM_DAILY_CALL_LIMIT: 5, MAPS_DAILY_CALL_LIMIT: 5, WEB_RESEARCH_PROVIDER: "mock", WEB_RESEARCH_DAILY_LIMIT: 5 },
      fetchFn,
    );
    const p = PERSONAS["buyers-agent"];
    const reply = await llm.respond({ outcome: "NEED_DETAILS", requirements: { currency: "AED", mandatoryPreferences: [] } as never, shortlist: [], unavailableSources: [], questions: [], persona: p });
    expect(bodies[0]).toContain("Speak as Priya, a Buyer's Agent");
    expect(reply.text).toContain("Happy to help.");
  });
});

const base = {
  LLM_PROVIDER: "mock",
  MAPS_PROVIDER: "mock",
  LLM_DAILY_CALL_LIMIT: 5,
  MAPS_DAILY_CALL_LIMIT: 5,
  WEB_RESEARCH_PROVIDER: "mock",
  WEB_RESEARCH_DAILY_LIMIT: 5,
  OPENAI_API_KEY: "sk-secret",
  OPENAI_MODEL: "m",
  CHAT_AGENT: "openai",
  CHAT_AGENT_DAILY_LIMIT: 10,
} as const;

describe("chat agent loop", () => {
  const tool = (run: AgentTool["run"]): AgentTool => ({ name: "get_shortlist", description: "d", parameters: { type: "object", properties: {} }, run });
  const scripted = (...messages: unknown[]) => {
    const sent: Record<string, unknown>[] = [];
    const fetchFn = (async (_u: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ choices: [{ message: messages.shift() }] }), { status: 200 });
    }) as typeof fetch;
    return { sent, fetchFn };
  };

  it("uses the persona as the system prompt, runs the tool the model asked for, and returns the final text", async () => {
    const { sent, fetchFn } = scripted(
      { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "get_shortlist", arguments: "{}" } }] },
      { role: "assistant", content: "Here is what I found." },
    );
    const { agent } = createProviders(base, fetchFn);
    const out = await agent!.reply({ persona: PERSONAS["buyers-agent"], context: { n: 1 }, userText: "show me flats, mail me at a@b.com", tools: [tool(async () => ({ listings: [{ priceAed: 1250000 }] }))], maxSteps: 4 });
    expect(out.text).toBe("Here is what I found.");
    expect(out.toolsUsed).toEqual(["get_shortlist"]);
    expect(out.observed).toContain("1250000");
    const first = sent[0]!.messages as { role: string; content: string }[];
    expect(first[0]!.content).toBe(personaPrompt(PERSONAS["buyers-agent"]));
    expect(first[1]!.content).not.toContain("a@b.com");
    expect(JSON.stringify(sent)).not.toContain("sk-secret");
  });

  it("answers a tool failure or an unknown tool with an error result instead of crashing", async () => {
    const { sent, fetchFn } = scripted(
      { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "drop_tables", arguments: "{}" } }, { id: "c2", type: "function", function: { name: "get_shortlist", arguments: "{}" } }] },
      { role: "assistant", content: "Done." },
    );
    const { agent } = createProviders(base, fetchFn);
    const out = await agent!.reply({ persona: PERSONAS["buyers-agent"], context: {}, userText: "hi", tools: [tool(async () => { throw new Error("boom"); })], maxSteps: 3 });
    expect(out.text).toBe("Done.");
    expect(out.toolsUsed).toEqual([]);
    expect(JSON.stringify(sent[1])).toContain("unknown tool");
    expect(JSON.stringify(sent[1])).toContain("boom");
  });

  it("stops after maxSteps: the last call may not use tools", async () => {
    const call = { role: "assistant", content: null, tool_calls: [{ id: "c", type: "function", function: { name: "get_shortlist", arguments: "{}" } }] };
    const { sent, fetchFn } = scripted(call, { role: "assistant", content: "Final." });
    const { agent } = createProviders(base, fetchFn);
    const out = await agent!.reply({ persona: PERSONAS["buyers-agent"], context: {}, userText: "hi", tools: [tool(async () => ({}))], maxSteps: 2 });
    expect(out.text).toBe("Final.");
    expect(sent[1]).not.toHaveProperty("tools");
  });

  it("is off unless CHAT_AGENT=openai", () => {
    expect(createProviders({ ...base, CHAT_AGENT: "off" }).agent).toBeUndefined();
  });
});
