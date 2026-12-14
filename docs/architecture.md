# Architecture

```mermaid
flowchart TD
 U[Customer UI] --> API[NestJS API]
 API --> S[Load state and extract requirements]
 S --> P[Supervisor and policy validation]
 P --> I[Internal inventory]
 P --> E[Authorized external comparables]
 P --> G[Resolve location then PostGIS search]
 I --> A[Aggregate and deduplicate]
 E --> A
 G --> A
 A --> R[Route enrichment and availability verification]
 R --> K[Deterministic ranking]
 K --> C[Sales consultant and response validation]
 C --> DB[Persist and stream response]
 DB --> W[Wait for next message or domain event]
 W --> S
```

## Execution semantics
API authenticates tenant and customer, persists message with idempotency key, increments requirement version only on changed preferences, creates run and outbox event atomically. Worker claims job, loads snapshot, validates supervisor plan against allowed task enum and stage policy. Fan out independent tasks with bounded concurrency and per-tool deadlines; use allSettled semantics. Geospatial branch resolves target then queries PostGIS. Route enrichment waits for candidates. Market comparison may start at community level then enrich shortlisted properties. Missing providers yield partial status, never invented data. Persist each task result and evidence. Before publishing, compare requirement version and discard superseded results. Use optimistic locking and per-opportunity serialization for mutations. Retry transient errors with bounded exponential backoff; no retry of non-idempotent actions without reconciliation. Cap agent iterations, tokens and cost per run. If no matches, ask permission to relax constraints. If all sources fail, report failure rather than no inventory.

## Agent responsibilities
Requirements: structured extraction and merge explicit corrections; supervisor: select allowed tasks; inventory: read-only filtered search; geo: resolve target, radius and routes; market: authorized comparables, provenance; matching: deterministic filters/scoring; finance: code-based costs and yield; consultant: grounded response; qualification: missing preferences and readiness; objections: evidence-based alternatives; viewing: verify availability and propose slots; follow-up: consent and relevance; negotiation: draft offer only; compliance: deterministic policy plus review; closing: checklist and verified milestones.

## Deal lifecycle
NEW -> QUALIFIED -> RESEARCHING -> SHORTLISTED -> VIEWING_PROPOSED -> VIEWING_CONFIRMED -> VIEWED -> NEGOTIATING -> OFFER_PENDING_APPROVAL -> OFFER_SUBMITTED -> OFFER_ACCEPTED -> DOCUMENTATION -> TRANSFER_PENDING -> CLOSED_WON. Allow explicit return to research, ON_HOLD, CLOSED_LOST; rejected offers return to negotiation. Enforce transitions in backend, not LLM. Closing requires verified transfer evidence and broker authorization. Offer approval binds exact amount, property, customer, expiry and payload hash; changes invalidate approval.

## Events
customer.message.received, requirements.updated, listing.price.changed, listing.unavailable, viewing.confirmed, viewing.completed, offer.approved, offer.submitted, offer.accepted, offer.rejected, followup.due, transfer.verified. Transactional outbox, unique event IDs, consumer deduplication, retry/dead-letter queue. Follow-up checks consent, frequency, opt-out and deal status at send time. No live sends in MVP.

## Ranking
Hard filter verified availability, sale purpose, budget and explicit mandatory preferences. Internal actionable inventory separate from external comparables. Score normalized components: budget 30%, proximity 30%, market value 20%, preferences 15%, freshness 5%. Missing evidence must be visible; renormalize available soft weights and report coverage, never treat missing as verified. Stable tie-break by listing ID. No automatic budget expansion. Recheck availability before viewing.

## Deployment
Start modular monolith plus worker; separate services only when justified. PostgreSQL is canonical; Redis is queue/cache, not deal truth. SSE streams sanitized progress events, supports reconnect by event sequence. UI includes customer chat, property cards, evidence, broker pipeline, run traces and approval queue. No hidden model reasoning exposed; show concise action summaries.
