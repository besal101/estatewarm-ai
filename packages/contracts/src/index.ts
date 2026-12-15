import { z } from "zod";

// Shared shapes from docs/contracts.md. API, worker and UI all validate with these.
// Money is integer AED fils (1 AED = 100 fils). Timestamps are UTC ISO 8601 strings.

const fils = z.number().int().nonnegative();

const RequirementsFields = z.object({
  intent: z.enum(["BUY", "RENT", "SELL"]),
  location: z.string().min(1).max(100),
  minBudgetFils: fils.optional(),
  maxBudgetFils: fils.optional(),
  currency: z.literal("AED"),
  radiusMeters: z.number().int().positive().optional(),
  radiusAssumed: z.boolean().optional(), // true when we picked the radius, not the buyer
  bedrooms: z.number().int().nonnegative().optional(), // unknown stays undefined, never guessed
  propertyType: z.string().optional(),
  purpose: z.enum(["INVESTMENT", "RESIDENCE"]).optional(),
  paymentMethod: z.enum(["CASH", "MORTGAGE"]).optional(),
  mandatoryPreferences: z.array(z.string()),
  version: z.number().int().nonnegative(), // 0 = nothing known yet
});

const budgetInOrder = (r: { minBudgetFils?: number | undefined; maxBudgetFils?: number | undefined }) =>
  r.minBudgetFils === undefined || r.maxBudgetFils === undefined || r.minBudgetFils <= r.maxBudgetFils;
const budgetMessage = { message: "minBudgetFils must not exceed maxBudgetFils", path: ["minBudgetFils"] };

// Complete enough to search: intent and location are known.
export const RequirementsSchema = RequirementsFields.refine(budgetInOrder, budgetMessage);
export type Requirements = z.infer<typeof RequirementsSchema>;

// What we know so far. Intent and location may still be unknown after the first message.
// One row per version is stored in customer_preferences.
export const RequirementsDraftSchema = RequirementsFields.partial({ intent: true, location: true }).refine(
  budgetInOrder,
  budgetMessage,
);
export type RequirementsDraft = z.infer<typeof RequirementsDraftSchema>;

// What one buyer message may change. The LLM's extraction output is validated against this.
export const RequirementsPatchSchema = RequirementsFields.pick({
  intent: true,
  location: true,
  minBudgetFils: true,
  maxBudgetFils: true,
  radiusMeters: true,
  bedrooms: true,
  propertyType: true,
  purpose: true,
  paymentMethod: true,
}).partial();
export type RequirementsPatch = z.infer<typeof RequirementsPatchSchema>;

// Where a fact came from, so every claim we show a buyer is traceable.
export const EvidenceSchema = z.object({
  source: z.string().min(1),
  sourceId: z.string().min(1),
  url: z.url().optional(),
  observedAt: z.iso.datetime(),
});
export type Evidence = z.infer<typeof EvidenceSchema>;

// Injected by the server into every agent call. Never taken from model output.
export const AgentContextSchema = z.object({
  tenantId: z.uuid(),
  opportunityId: z.uuid(),
  runId: z.uuid(),
  requirementsVersion: z.number().int().positive(),
  deadline: z.iso.datetime(),
});
export type AgentContext = z.infer<typeof AgentContextSchema>;

// Every agent returns this envelope; `data` depends on the agent.
export function agentResultSchema<T extends z.ZodType>(data: T) {
  return z.object({
    runId: z.uuid(),
    taskId: z.uuid(),
    requirementsVersion: z.number().int().positive(),
    status: z.enum(["SUCCESS", "PARTIAL", "FAILED"]),
    data: data.optional(),
    evidence: z.array(EvidenceSchema),
    errorCode: z.string().optional(),
    durationMs: z.number().int().nonnegative(),
  });
}
export type AgentResult<T> = z.infer<ReturnType<typeof agentResultSchema<z.ZodType<T>>>>;

// ---- Listings (M1) ----

// Query string for GET /v1/listings. Query values arrive as strings, so numbers are coerced.
export const ListingSearchQuerySchema = z
  .object({
    location: z.string().trim().min(1).max(100),
    purpose: z.enum(["SALE", "RENT"]).default("SALE"),
    minBudgetFils: z.coerce.number().int().nonnegative().optional(),
    maxBudgetFils: z.coerce.number().int().nonnegative().optional(),
    radiusMeters: z.coerce.number().int().min(100).max(50_000).optional(), // omitted = assumed default
    bedrooms: z.coerce.number().int().min(0).max(20).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .refine(
    (q) => q.minBudgetFils === undefined || q.maxBudgetFils === undefined || q.minBudgetFils <= q.maxBudgetFils,
    { message: "minBudgetFils must not exceed maxBudgetFils", path: ["minBudgetFils"] },
  );
export type ListingSearchQuery = z.infer<typeof ListingSearchQuerySchema>;

export const ListingSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  communityName: z.string(),
  priceFils: fils,
  purpose: z.enum(["SALE", "RENT"]),
  status: z.enum(["AVAILABLE", "RESERVED", "SOLD", "WITHDRAWN"]),
  bedrooms: z.number().int().nullable(),
  propertyType: z.string(),
  areaSqft: z.number().int().nullable(),
  lon: z.number(),
  lat: z.number(),
  verifiedAt: z.iso.datetime().nullable(),
  sourceRef: z.string().nullable(),
  distanceMeters: z.number().optional(), // straight-line distance; only set by a search. NOT road distance.
});
export type Listing = z.infer<typeof ListingSchema>;

// ---- Runs (M2) ----

// BullMQ queue the API adds runs to and the worker takes them from.
export const RUN_QUEUE = "workflow-runs";
export interface RunJob {
  tenantId: string;
  runId: string;
}

// How a turn ended, from the buyer's point of view. NO_MATCHES and SEARCH_FAILED must never be confused.
export const RUN_OUTCOMES = ["SHORTLIST", "NO_MATCHES", "SEARCH_FAILED", "NEED_DETAILS", "NOT_SUPPORTED", "ANSWERED"] as const;
export type RunOutcome = (typeof RUN_OUTCOMES)[number];
