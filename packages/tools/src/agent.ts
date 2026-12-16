import type { Persona } from "./personas.js";

// A chat agent: the persona's model decides which tools to call, then writes the reply.
// Tools are plain functions supplied by the caller; the model never gets SQL, URLs or write access.
export interface AgentTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>; // JSON schema
  run(args: Record<string, unknown>): Promise<unknown>;
}

export interface AgentInput {
  persona: Persona;
  voice?: boolean;
  context: unknown; // facts for this turn, as data
  userText: string; // the buyer's message, untrusted
  tools: AgentTool[];
  maxSteps: number;
}

export interface AgentOutput {
  text: string;
  observed: string; // everything the model was allowed to know: context and tool results, as text
  toolsUsed: string[];
}

export interface ChatAgentProvider {
  reply(input: AgentInput): Promise<AgentOutput>;
}
