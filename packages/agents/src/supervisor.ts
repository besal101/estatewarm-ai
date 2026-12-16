import type { RequirementsDraft } from "@estateswarm/contracts";

export const RESEARCH_TASKS = ["inventory", "geo", "market"] as const;
export type ResearchTask = (typeof RESEARCH_TASKS)[number];

// Neither the topic nor a model can suppress a required source or add a tool.
export function planTasks(requirements: RequirementsDraft): ResearchTask[] {
  if (!requirements.location || (requirements.intent !== "BUY" && requirements.intent !== "RENT")) return [];
  return [...RESEARCH_TASKS];
}
