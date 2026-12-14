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
