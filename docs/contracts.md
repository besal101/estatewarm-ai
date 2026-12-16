# Contracts

Use Zod schemas shared across API, workers and UI. Monetary values integer AED fils; coordinates longitude then latitude; timestamps UTC ISO 8601. All IDs UUID unless provider ID.

```ts
interface Requirements {
  intent: "BUY" | "RENT" | "SELL";
  location: string;
  minBudgetFils?: number;
  maxBudgetFils?: number;
  currency: "AED";
  radiusMeters?: number;
  radiusAssumed?: boolean;
  bedrooms?: number;
  propertyType?: string;
  purpose?: "INVESTMENT" | "RESIDENCE";
  paymentMethod?: "CASH" | "MORTGAGE";
  mandatoryPreferences: string[];
  version: number;
}
interface Evidence {
  source: string;
  sourceId: string;
  url?: string;
  observedAt: string;
}
interface AgentResult<T> {
  runId: string;
  taskId: string;
  requirementsVersion: number;
  status: "SUCCESS" | "PARTIAL" | "FAILED";
  data?: T;
  evidence: Evidence[];
  errorCode?: string;
  durationMs: number;
}
interface AgentContext {
  tenantId: string;
  opportunityId: string;
  runId: string;
  requirementsVersion: number;
  deadline: string;
}
```

Tool registry: searchInventory(filters), resolveLocation(text), searchNearby(filters, coordinates, radius), computeRoutes(origin, destinations), searchComparables(filters), verifyListing(id), calculateCosts(input), calculateYield(input), draftResponse(evidence). Later: proposeViewing, requestApproval, draftOffer, createFollowup. Each tool has input/output schema, capability, timeout, audit policy and tenant context injected server-side. Never accept tenant identity from model arguments.

Provider interfaces: LlmProvider.extract/respond, SpecialistProvider (bounded focus selection); MapsProvider.resolve/routeMatrix; MarketProvider.searchComparables; CommunicationProvider.send (disabled by default). Return typed errors and provenance. Mock providers deterministic; label mock results in UI.

API: POST /v1/conversations; POST /v1/conversations/:id/messages (Idempotency-Key, returns 202 and runId); GET /v1/conversations/:id/messages; GET /v1/runs/:id; GET /v1/runs/:id/events (SSE); GET /v1/opportunities; GET /v1/opportunities/:id; GET /v1/listings/:id; later POST /v1/approvals/:id/decision. All endpoints authenticated and tenant-scoped. SSE events: run.started, task.started, task.completed, task.failed, shortlist.ready, response.ready, run.completed, run.failed. Include sequence, runId, timestamp; no sensitive tool payloads.
