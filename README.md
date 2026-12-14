# EstateSwarm AI

Multi-tenant, agentic real-estate sales platform. See `project.md` for the mission and `docs/` for the specification.
Progress per milestone is in `PROGRESS.md`. **Current state: M0–M3 done (foundation, inventory search, agent swarm, chat UI + broker dashboard).** All data is fictional, all providers are mocked.

## Layout

```
apps/
  api/        NestJS HTTP API: /health, /v1/listings                 -> http://localhost:4000
  worker/     BullMQ worker: executes agent runs; re-queues unfinished runs at start-up
  web/        Next.js UI: dev login, customer chat, broker dashboard  -> http://localhost:3000
packages/
  config/     Reads and validates environment variables (Zod)
  contracts/  Shared Zod schemas: Requirements, Evidence, AgentContext, AgentResult
  db/         PostgreSQL pool, withTenant(), SQL migrations, fictional seed, listing repository
  tools/      Provider interfaces + mocks: LLM (extract/plan/respond), maps, market comparables
  agents/     The agents as plain functions: requirements, supervisor, inventory, geo, market, consultant; ranking
  orchestration/  LangGraph graph per turn, startTurn (message in), executeRun (worker)
```

How the pieces connect: each package compiles `src/` to `dist/` with `tsc`. Apps import packages by name
(`@estateswarm/db`), which pnpm links to `packages/db`. Turborepo (`turbo.json`) builds packages before the apps
that use them. Everything is ES modules, so relative imports end in `.js` even in `.ts` files.

## Requirements

- Node.js 24+, pnpm 11 (`corepack enable` or `npm i -g pnpm`)
- Docker **or** Podman with compose (for PostGIS and Redis)

## Setup

```sh
cp .env.example .env          # local-only credentials; never commit .env
docker compose up -d          # or: podman machine start && podman compose up -d
pnpm install
pnpm build
pnpm db:migrate               # applies packages/db/migrations/*.sql not applied yet
pnpm db:seed                  # fictional listings for two demo tenants (safe to re-run)
```

## Run

Three processes, each in its own terminal:

```sh
pnpm --filter @estateswarm/api start      # API on :4000   (check: curl localhost:4000/health)
pnpm --filter @estateswarm/worker start   # runs the agents
pnpm --filter @estateswarm/web dev        # UI on :3000
```

Open http://localhost:3000, log in as **Demo Customer A** and type
“I want to buy near Dubai Hills for AED 1–2 million.” Then try “2 bedrooms please” or change the budget in
the preferences panel. Log in as **Demo Broker A** to see the pipeline and each run's agent trace.

### Calling the API

Every `/v1` endpoint needs a token. Seeded fictional users: `broker-a@example.test`, `customer-a@example.test` (tenant A), `broker-b@example.test` (tenant B).

```sh
TOKEN=$(pnpm --silent --filter @estateswarm/api dev-token broker-a@example.test | tail -1)
curl -G localhost:4000/v1/listings -H "Authorization: Bearer $TOKEN" \
  --data-urlencode "location=Dubai Hills" -d minBudgetFils=100000000 -d maxBudgetFils=200000000
curl localhost:4000/v1/listings/<id> -H "Authorization: Bearer $TOKEN"
```

Search parameters: `location` (required; mock maps knows Dubai Hills, Downtown Dubai, Dubai Marina, JVC), `purpose` (SALE|RENT, default SALE),
`minBudgetFils`, `maxBudgetFils` (AED x 100), `radiusMeters` (default 5000, reported as `radiusAssumed: true`), `bedrooms`, `limit`.
Only AVAILABLE listings are returned, nearest first. `distanceMeters` is straight-line distance, not road distance.

### How tenant isolation works

1. The token (`apps/api/src/auth/token.ts`) carries `userId` + `tenantId`, signed with `AUTH_SECRET`.
2. `AuthGuard` verifies it and checks the membership still exists in the database.
3. Queries run inside `withTenant()` (`packages/db/src/pool.ts`), which switches to the `estateswarm_app` role and sets the tenant.
4. Repositories filter by `tenant_id`, and Postgres Row-Level Security (migration 002) hides other tenants' rows as a second layer.

`/health` returns `{"status":"ok","db":"up","redis":"up"}` with HTTP 200, or HTTP 503 naming what is down.

### How one buyer message is handled (M2)

1. `startTurn` (`packages/orchestration/src/turn.ts`): in one transaction, save the message, let the requirements
   agent update the requirements (new version only if something changed), create a QUEUED run.
2. The worker calls `executeRun` (`run.ts`), which runs the LangGraph graph (`graph.ts`):
   supervisor → inventory + geo + market in parallel → deterministic ranking → consultant.
3. Before saving the shortlist and reply, it re-checks the requirements version. If the buyer changed
   their requirements meanwhile, the run is SUPERSEDED and saves nothing.

### Chat API (M3)

| Endpoint | Who | What |
|---|---|---|
| `POST /v1/dev/login` | anyone (dev only) | `{ email }` → token for a seeded user |
| `POST /v1/conversations` | customer | start a conversation |
| `GET /v1/conversations[/:id]` | customer (own) / staff | list, or current requirements + latest run ids |
| `GET /v1/conversations/:id/messages` | customer (own) / staff | messages |
| `POST /v1/conversations/:id/messages` | customer | `{ text }` + `Idempotency-Key` header → 202 `{ runId }` |
| `POST /v1/conversations/:id/preferences` | customer | `{ patch: { maxBudgetFils, bedrooms, ... } }` + `Idempotency-Key` → 202 |
| `GET /v1/runs/:id` | customer (own) / staff | status + ranked shortlist with evidence (staff also get agent tasks) |
| `GET /v1/runs/:id/events` | customer (own) / staff | SSE progress; send `Last-Event-ID` to resume |
| `GET /v1/opportunities[/:id]` | staff | pipeline; detail with requirement history, messages, run traces |

## Checks

```sh
pnpm lint               # ESLint over the whole repo
pnpm typecheck          # tsc --noEmit in every package
pnpm test               # unit tests (*.test.ts), no database needed
pnpm test:integration   # *.int.test.ts against running PostGIS + Redis; run db:migrate first
pnpm test:e2e           # Playwright, real browser; needs pnpm build, db:migrate, db:seed first
```

First time only: `pnpm --filter @estateswarm/web exec playwright install chromium`.

CI (`.github/workflows/ci.yml`) runs all of the above plus migrate, seed and an API health check.

## Adding a migration

Create `packages/db/migrations/00N_description.sql` (next number), then `pnpm build && pnpm db:migrate`.
Never edit a migration that has already been applied; add a new one instead.

## Not included

No API credentials, real customer data, live messaging, scraping or payments. External portal access and UAE compliance review remain unresolved (see `docs/security.md`).
