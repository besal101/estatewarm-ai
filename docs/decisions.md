# Initial architecture decisions

- TypeScript-first modular monolith plus worker; avoid premature microservices.
- LangGraph per-turn orchestration, BullMQ jobs, PostgreSQL canonical state; Temporal deferred.
- PostGIS before route matrix; deterministic ranking before LLM explanation.
- Authorized external providers only; mock default.
- One customer-facing agent; backend policy controls writes.
- Initial radius 5 km and ranking weights are configurable assumptions, not buyer requirements.
  Record future decisions here with date, alternatives, rationale and consequences.

## 2026-12-14 — M0 foundation choices
- **Plain SQL migrations + small runner** instead of an ORM/migration tool. Alternatives: Prisma, Drizzle, node-pg-migrate. Rationale: PostGIS types and RLS are first-class in SQL; easy to read and learn. Consequence: no generated types for rows; repositories map rows by hand.
- **ES modules everywhere.** NestJS 12 is ESM-only. Consequence: `.js` suffix on relative imports.
- **TypeScript 6.0, not 7.** typescript-eslint supports `<6.1`. Revisit when it supports 7.
- **ioredis pinned `~6.1.1`.** 6.2.0 was under pnpm's minimum release age; we avoid bypassing that supply-chain check.
- **Provider env vars accept only `mock`** until M4 adds real adapters, so a typo cannot enable a live provider.

## 2026-12-14 — M1 auth and tenancy
- **Self-signed HMAC bearer tokens** (`apps/api/src/auth/token.ts`) instead of an identity provider. Alternatives: Auth0/Clerk/Keycloak (OIDC), session cookies. Rationale: no external dependency or account needed yet; easy to read. Consequence: no login UI, refresh or revocation beyond removing a membership; replace with OIDC before the pilot.
- **Role comes from the database, not the token.** The guard re-reads the membership every request, so access can be removed instantly. Cost: one small query per request.
- **RLS via `SET LOCAL ROLE estateswarm_app`** inside `withTenant()`, rather than a second DB login with its own password. Rationale: no extra secret, same isolation guarantee for queries. Consequence: the app's DB login still owns the tables; split owner and app logins before production.
- **Unknown location returns 422**, never a guessed coordinate. Default radius is reported as `radiusAssumed: true`.

## 2026-12-14 — M2 swarm
- **Requirements are extracted in `startTurn`, not inside the graph.** The run is created with a fixed requirements version, which makes stale-run detection a simple version comparison. Cost: the extraction LLM call holds the opportunity row lock (acceptable: it serializes turns per deal, which we want).
- **The QUEUED run row is the outbox.** No separate outbox table yet; the worker re-queues unfinished runs at start-up and BullMQ `jobId = runId` dedupes. Revisit with domain events in M5.
- **Separate state keys per research node** instead of one list with a reducer: parallel nodes never write the same key, which is easier to read.
- **A failed run is not retried automatically** (provider failures are already handled per task). Crashed runs (still RUNNING) are retried up to 3 attempts.

## 2026-12-14 — M3 experience
- **SSE via fetch, not EventSource.** EventSource cannot send an Authorization header; the alternatives (token in URL, cookies + CSRF) are worse. The client implements reconnect with Last-Event-ID itself (`apps/web/lib/api.ts`).
- **Progress events stored in Postgres (`run_events`) and polled by the SSE endpoint.** Simple and survives restarts; costs one query per 300 ms per open stream. Replace with LISTEN/NOTIFY or Redis pub/sub when load testing demands it.
- **Event sequence numbers assigned under a run-row lock (FOR NO KEY UPDATE)**, so they are gap-free and visible in order; FOR UPDATE deadlocked against foreign-key locks.
- **Preference edits are turns.** The form sends a structured patch through the same `startTurn` as chat, so versions, stale checks and idempotency apply to both.
- **Token in sessionStorage, API called cross-origin with CORS limited to WEB_ORIGIN.** Fine for the dev login; revisit together with OIDC.

## 2026-12-15 — M4 real providers
- **OpenAI Chat Completions and Google Geocoding over plain `fetch`**, selected by `LLM_PROVIDER` / `MAPS_PROVIDER`. Alternatives: vendor SDKs, Anthropic. Rationale: two endpoints do not justify a dependency; `.env.example` already named OpenAI. The model name comes from config.
- **The model writes only an opening sentence; code writes all facts.** Alternative: model writes the whole reply and a checker verifies claims. Rationale: free-text claims cannot be checked reliably. Consequence: replies read like the template.
- **Daily call caps are in memory per process.** Move to Redis before running more than one instance.
- **No `routeMatrix` yet**, so no drive times are shown. No real market adapter without an authorized agreement.

## 2026-12-15 — M5 sales (API slice)
- **Rules in `packages/db/src/sales.ts`, not in the LLM or controllers.** Every mutation locks the opportunity row first, so concurrent or replayed requests serialize. Duplicates are prevented by constraints (one live viewing per deal and listing, idempotency keys, locked follow-up rows), not by hoping a retry never happens.
- **Viewing = customer request -> broker approval (offers slots) -> customer confirmation.** The approval binds to a SHA-256 of the requested action (deal, listing, viewing). It is re-checked at decision time and expires after 48 hours.
- **Cancellations are returned, not thrown**, because a thrown error rolls back the transaction that records the cancellation.
- **No event bus yet.** `processed_events` and a domain-event outbox are not built; idempotency comes from the constraints above. Revisit with offers in M6.
- **Follow-ups go to chat only** and are re-checked at send time (consent, opt-out, deal status, takeover, one per 24 hours). Consent revoked => queued tasks are cancelled at once and the send-time check is a second layer.
- **Takeover = `opportunities.ai_paused`.** A paused run finishes as SUPERSEDED and writes no reply. The customer sees no automatic notice yet.
- **Mortgage maths is code** (`packages/agents/src/finance.ts`). No default interest rate: the caller supplies it, and the 4% transfer fee is a labelled, overridable assumption.

## 2026-12-15 — Questions in the chat
- **Topic rules, not an LLM classifier** (`classifyTopic`): free, deterministic, testable. Cost: unusual phrasing is treated as a search. Revisit with real conversation logs.
- **Mortgage steps are one fixed, generic text** with no UAE-specific figures, so nothing in it can be stale or wrong. Payment figures come from `mortgageEstimate`; the rate must come from the buyer.
- **Market questions are declined** ("I can't predict the market"), per docs/security.md (no invented returns, no investment advice).
- **Objections reorder, they never widen.** Price/distance/size objections sort the already-qualifying options; the hard filters and the budget are untouched.
- **New run outcome `ANSWERED`** (migration 006). Such runs are skipped when choosing which shortlist the UI shows and which run counts as "previous".

## 2026-12-15 — Location resolution
- **The brokerage's own communities are checked before the maps provider** (`resolve` in `packages/agents/src/research.ts`). Google answers "Dubai Hills" with the Dubai city centre (a partial, approximate match), which put the search radius 11 km from the right listings.
- **The Google adapter rejects `partial_match` results** and asks the buyer instead of guessing. The smoke test now checks the distance to the real area instead of a loose tolerance.

## 2026-12-15 — M6 closing
- **Stage rules are one table in `packages/db/src/closing.ts`** (`FORWARD`), enforced on every move. A rejected, changed or expired offer returns the deal to NEGOTIATING; CLOSED_* are final; ON_HOLD returns to the stage it left.
- **Offer approval binds to a SHA-256 of {offer, deal, listing, customer, amount, expiry}.** It is checked when the approval is decided and again when the offer is submitted, from the offer's current values. Editing the offer through the app cancels the approval; editing the row behind the app's back is caught at submission.
- **Four eyes:** the person who drafted an offer cannot approve it.
- **"Submitted" is a record, not an action.** No seller, registry, bank or payment is contacted. A broker submits outside the system and records it here.
- **Closing needs a TransferVerifier (trusted source) AND every document verified AND a staff call.** Only a mock verifier exists; a real registry or escrow integration needs an agreement first, so real deals cannot be closed through this yet.
- **Durable timers = a Postgres table swept by the worker.** Offer expiry is also checked when an offer is used, so a late sweep cannot let an expired offer through. Redelivery is harmless: the timer row is locked and fires once.
- **Temporal evaluation (roadmap M6): not adopted yet.** Alternatives: Temporal (durable workflows, built-in timers and retries) vs. Postgres timers. With one timer kind (offer expiry), one worker process and every transition already idempotent in SQL, Temporal would add a cluster to run for no behaviour we lack. Revisit when there are several timer kinds, multi-step waits with retries (document chasing, follow-up cadences), or more than one worker fleet. Migration path: timers are `deal_timers` rows with `kind` and `ref_id`; each kind becomes a Temporal timer/signal while the SQL rules stay the source of truth.
- **Returned, not thrown, wherever new state must be saved** (expiry, invalidation, withdrawal), because a throw rolls the transaction back.
- **Investment questions (2026-12-15):** "will I get a good return" is routed as a market question. The reply says no return can be promised and, if the buyer gives a rent with a period ("rent of AED 90,000 a year"), computes gross yield per listing in code. We never supply a rent: there is no verified rent source, and the reply says gross yield ignores service charges, vacancy, fees and interest.
- **Web research agent for opinion questions (2026-12-15).** Requested instead of a crawler. We use OpenAI's built-in web search tool, so the model searches and we never fetch arbitrary URLs (docs/security.md forbids arbitrary network tools and scraping). The question is redacted and capped, the model gets no other tools, and web text is untrusted: it is stripped of links and markdown, shown only as labelled text with up to 5 https sources, and never changes requirements, listings, prices or decisions. No cited sources means no answer. Opinion questions no longer trigger a listing search. Off (mock) by default because it is billed.
- The AI greeting line is skipped for answer-only replies (it added noise like "I'm excited to find the perfect spot").
- **Personas (2026-12-15).** Three personas from the MIT repo hoangtng/real-estate-agents are shortened and adapted to Dubai/AED in `packages/tools/src/personas.ts`. They go into the LLM prompts for the opening line and the web summary only, and each reply carries an "(AI assistant)" label, so a persona never claims to be a person or to have a human history. The other nine agents and all 12 skills are vendored for Claude Code (`.claude/`), not wired into the app: they are US-market documents (CMAs, escrow, state law) with no chat surface here. Skills that would fit later: offer-strategy-builder and investment-property-underwriter (staff deal panel), transaction-timeline-manager (documentation checklist), compliance-audit (M7).
- **Agentic persona replies (2026-12-15).** Requested so the persona's full prompt drives the chat reply. This relaxes the earlier rule that the LLM only writes one opening line and code writes every sentence. What replaces it: (1) a fixed set of read-only tools (no SQL, no URLs, no writes); (2) rate, term and rent are accepted only when the buyer typed them, enforced in the tool, not the prompt; (3) a grounding check on the final text (figures must appear in the facts, tool results or the buyer's message; no links, promises or claimed actions), with fallback to the code-written reply; (4) disclaimers, sources, labels and the demo-data note appended by code; (5) the search itself still runs in code, so the cards are never model-written. Limits: the agent sees only the current message, not earlier turns, and writes amounts in full ("AED 1,250,000"), so a rounded figure ("about 14 years") fails the check and falls back. Cost: 2 to 5 billed calls per message, capped per day. Off by default.


## 2026-12-16 — Research on every eligible turn

- A complete buy or rent inquiry always refreshes inventory, nearby listings and comparables. This costs more than reusing previous results but catches changes before the consultant answers. Only the presentation can skip replacing unchanged cards. Web research for opinion questions joins the same graph step and is read at most once.
- The supervisor owns a fixed plan. Under `CHAT_AGENT=openai`, three independent analysts can choose how to explain the evidence. Each receives limited numeric observations and returns an allowed focus. Code retains the lookup, ranking, calculations, fallback and viewing approval rules. Analysts share the existing chat quota and task deadlines.
- Both property queries enforce the radius. A failed nearby query previously allowed out-of-radius community matches. Rental searches exclude the demo sale comparables.

## 2026-12-16 — Visual workflow

- The customer view consumes a shared allowlist of structured step fields on SSE events and run details. Raw agent tasks remain restricted to staff. Unknown steps are omitted. The diagram shows only recorded actions, counts and explanation choices.
- Playback never runs a new search. The graph reveals parallel agents together, with separate durations available in each step. The typewriter effect begins after the stored assistant message is available, keeping validation and the superseded-run check ahead of display.
- Local portrait and residence illustrations use CSS background positioning. They represent fictional people and sample properties. The ranker has its own scoring icon to distinguish the deterministic calculation.
