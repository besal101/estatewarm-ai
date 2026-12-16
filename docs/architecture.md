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
API authenticates tenant and customer, persists message with idempotency key, increments requirement version only on changed preferences, creates run and outbox event atomically. Worker claims job, loads snapshot, uses the fixed supervisor plan for every complete buy or rent search. An opinion question adds one parallel web lookup. The model can choose how to explain the results within a fixed set of options. It cannot select sources or change the ranking. Fan out independent tasks with bounded concurrency and per-tool deadlines; use allSettled semantics. Geospatial branch resolves target then queries PostGIS. Route enrichment waits for candidates. Market comparison may start at community level then enrich shortlisted properties. Missing providers yield partial status, never invented data. Persist each task result and evidence. Before publishing, compare requirement version and discard superseded results. Use optimistic locking and per-opportunity serialization for mutations. Retry transient errors with bounded exponential backoff; no retry of non-idempotent actions without reconciliation. Cap agent iterations, tokens and cost per run. If no matches, ask permission to relax constraints. If all sources fail, report failure rather than no inventory.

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

## Live speech and commercial decisions

Each WebRTC connection uses a transcription credential minted after authenticating the customer and checking the current owner and broker state in one query. The browser manages speech detection, tracks transcription item IDs, limits itself to one outstanding commit and releases the mic on teardown. The call and preview paths do not log transcripts or credentials. Partial text is untrusted. Keep body logging off in proxies and observability tools.

Speech onset starts a read-only preview. Text deltas are coalesced over 300 ms and late responses cannot replace a newer search. Preview calls run the graph with tenant-scoped inventory, local deterministic providers and ephemeral step collection. They skip opinion research, durable writes, viewing actions and queue dispatch. After speech stops, only the matching completion enters the existing idempotent message path. The usual worker supersession and broker checks apply. The user may see a different final result if the transcript, availability, location resolution or saved search changed.

The supervisor still controls source selection. Three parallel rules-based agents examine the ranked shortlist and join at the consultant. Sales recommends a follow-up. Finance uses the buyer's quoted terms. Investment uses a buyer-supplied rent with an explicit period. Calculations are written by code. None of the three can widen search filters, alter ranking, book a viewing or contact a lead. The validated step summary exposes decisions and numeric assumptions. Staff retain the full task record.

Input audio flows directly from the browser to OpenAI. For a spoken reply the API retrieves the latest completed voice message by tenant, owner, conversation and run. It rejects stale runs and paused opportunities. It expands AED amounts into spoken place values and sends a bounded script to an isolated Realtime WebSocket. The browser schedules streamed 24 kHz PCM16 in Web Audio. Speech onset immediately stops queued audio sources and aborts playback without clearing the caller's speech buffer. A disconnect closes the upstream socket. Voice generation is capped per user, run and tenant through Redis. Load-test speech output bandwidth separately from text chat.

Redis tracks session issuance and preview request rates. There is no cross-customer transcript cache. These limits do not enforce actual audio-spend ceilings. Measure speech-to-first-match and end-of-speech-to-final latency separately before increasing concurrency.
