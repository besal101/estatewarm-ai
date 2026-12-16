import {
  commercialType,
  RequirementsDraftSchema,
  RequirementsPatchSchema,
  type RequirementsDraft,
  type RequirementsPatch,
} from "@estateswarm/contracts";
import type { LlmProvider } from "@estateswarm/tools";

// Requirements agent: reads one buyer message and merges what it says into the known requirements.
export async function updateRequirements(
  llm: LlmProvider,
  current: RequirementsDraft,
  text: string,
  defaultRadiusMeters: number,
) {
  // The LLM read untrusted text, so its output is untrusted too: validate it like user input.
  const patch = RequirementsPatchSchema.parse(await llm.extract(text));
  return mergeRequirements(current, patch, defaultRadiusMeters);
}

// Applies a patch (from the LLM, or from the buyer's preferences form).
// The version only goes up when something actually changed.
export function mergeRequirements(
  current: RequirementsDraft,
  patch: RequirementsPatch,
  defaultRadiusMeters: number,
): { requirements: RequirementsDraft; changed: boolean } {
  const next: RequirementsDraft = { ...current, ...patch };

  // An office request shouldn't inherit the previous apartment's bedrooms.
  if (patch.propertyType && commercialType(patch.propertyType) && !commercialType(current.propertyType) &&
      patch.bedrooms === undefined) delete next.bedrooms;
  if (patch.bedrooms !== undefined && !patch.propertyType && commercialType(current.propertyType)) delete next.propertyType;

  if (patch.radiusMeters !== undefined) next.radiusAssumed = false;
  if (next.location && next.radiusMeters === undefined) {
    next.radiusMeters = defaultRadiusMeters; // an assumption, flagged so the buyer is told
    next.radiusAssumed = true;
  }

  // "Change max budget to 0.8M" when the minimum was 1M: the newer statement wins, the old bound goes.
  if (next.minBudgetFils !== undefined && next.maxBudgetFils !== undefined && next.minBudgetFils > next.maxBudgetFils) {
    if (patch.maxBudgetFils !== undefined && patch.minBudgetFils === undefined) delete next.minBudgetFils;
    else delete next.maxBudgetFils;
  }

  const changed = canonical(next) !== canonical(current);
  next.version = changed ? current.version + 1 : current.version;
  return { requirements: RequirementsDraftSchema.parse(next), changed };
}

// Same content => same string, regardless of key order or `version`.
function canonical(r: RequirementsDraft): string {
  return JSON.stringify(
    Object.entries(r)
      .filter(([key, value]) => key !== "version" && value !== undefined)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}
