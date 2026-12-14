import type { RequirementsDraft } from "@estateswarm/contracts";
import type { LlmProvider } from "@estateswarm/tools";

// The only research tasks that exist. Whatever the LLM proposes is filtered to this list.
export const RESEARCH_TASKS = ["inventory", "geo", "market"] as const;
export type ResearchTask = (typeof RESEARCH_TASKS)[number];

// Supervisor: decides which research to run this turn.
// Policy is code, not model: no research without a location and a buy/rent intent.
export async function planTasks(llm: LlmProvider, requirements: RequirementsDraft): Promise<ResearchTask[]> {
  if (!requirements.location || (requirements.intent !== "BUY" && requirements.intent !== "RENT")) return [];
  const proposed = await llm.plan(requirements);
  return RESEARCH_TASKS.filter((task) => proposed.includes(task));
}
