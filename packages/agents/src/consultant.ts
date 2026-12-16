import type { RequirementsDraft } from "@estateswarm/contracts";
import { templateResponse, type ConsultantReply, type LlmProvider, type ResponseFacts } from "@estateswarm/tools";
import type { RankedListing } from "./ranking.js";
import type { ResearchTask } from "./supervisor.js";
import type { TaskResult } from "./task.js";

export const SHORTLIST_SIZE = 3;

const SOURCE_NAMES: Record<ResearchTask | "web", string> = {
  web: "web research",
  inventory: "community inventory search",
  geo: "nearby search",
  market: "market comparables",
};

const QUESTIONS: [keyof RequirementsDraft, string][] = [
  ["bedrooms", "How many bedrooms do you need?"],
  ["purpose", "Is this for you to live in, or an investment?"],
  ["paymentMethod", "Will you pay cash or use a mortgage?"],
];

// Decides WHAT to say, in code. Distinguishes "no matches" from "could not search".
export function decideFacts(
  requirements: RequirementsDraft,
  plan: ResearchTask[],
  results: TaskResult[],
  ranked: RankedListing[],
  extra: { intro?: string[]; objection?: ResponseFacts["objection"]; answeredOnly?: boolean; persona?: ResponseFacts["persona"] } = {},
): ResponseFacts {
  const failed = results.filter((t) => t.status === "FAILED");
  const listingSources = results.filter((t) => t.agent === "inventory" || t.agent === "geo");

  let outcome: ResponseFacts["outcome"];
  if (extra.answeredOnly) outcome = "ANSWERED"; // refreshed evidence, no replacement cards
  else if (plan.length === 0) outcome = requirements.intent === "SELL" ? "NOT_SUPPORTED" : "NEED_DETAILS";
  else if (listingSources.length === 0 || listingSources.every((t) => t.status === "FAILED")) outcome = "SEARCH_FAILED";
  else if (ranked.length === 0) outcome = "NO_MATCHES";
  else outcome = "SHORTLIST";

  return {
    outcome,
    requirements,
    shortlist: ranked.slice(0, SHORTLIST_SIZE).map(({ listing: l }) => ({
      id: l.id,
      title: l.title,
      priceFils: l.priceFils,
      bedrooms: l.bedrooms,
      distanceMeters: l.distanceMeters,
      areaSqft: l.areaSqft,
    })),
    unavailableSources: failed.map((t) => SOURCE_NAMES[t.agent as keyof typeof SOURCE_NAMES] ?? t.agent),
    ...(extra.intro?.length ? { intro: extra.intro } : {}),
    ...(extra.objection ? { objection: extra.objection } : {}),
    ...(extra.persona ? { persona: extra.persona } : {}),
    questions: QUESTIONS.filter(([field]) => requirements[field] === undefined)
      .map(([, question]) => question)
      .slice(0, 2),
  };
}

// Sales consultant agent: the LLM writes the words, then we check them.
// Any listing it cites must be in the shortlist; otherwise we use the safe template instead.
// Free text is safe because providers write facts from code (see openAiLlmProvider.respond).
export async function consultantAgent(llm: LlmProvider, facts: ResponseFacts): Promise<ConsultantReply & { grounded: boolean }> {
  const reply = await llm.respond(facts).catch(() => undefined);
  if (!reply) return { ...templateResponse(facts), grounded: false };
  const allowed = new Set(facts.shortlist.map((l) => l.id));
  const grounded = reply.text.trim().length > 0 && reply.citedListingIds.every((id) => allowed.has(id));
  return grounded ? { ...reply, grounded } : { ...templateResponse(facts), grounded };
}
