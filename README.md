# EstateSwarm AI

Multi-tenant, agentic real-estate sales platform. See `project.md` for the mission and `docs/` for the specification.
Progress per milestone is in `PROGRESS.md`. **Current state: M0–M3 done; M4 adapters built but not yet run against the real services.** All data is fictional; providers are mocked unless you switch them on.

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

### Questions in the chat (M5)

Each message is sorted by simple rules (`packages/agents/src/topic.ts`) and answered by code, not by the model:

| Buyer says | What happens |
|---|---|
| "What is the mortgage procedure?" | A general overview of the steps. With a rate and term ("5% over 25 years", optionally "30% down") it computes monthly payments for what they were last shown, with assumptions. Without them it asks; it never invents a rate. |
| "Is Dubai a good market for investment?" | Says it can't predict the market and offers a broker. |
| "Too expensive" / "too far" / "too small" | Re-orders the options the buyer already qualifies for (cheapest / closest / largest first). The budget is never widened automatically. |

If the message also changes the requirements, the search runs too. Otherwise the run ends as `ANSWERED` and the listing cards stay. Phrasing the rules miss falls back to a normal search.

### Sales API (M5)

| Endpoint | Who | What |
|---|---|---|
| `POST /v1/conversations/:id/viewings` | customer | `{ listingId }` + `Idempotency-Key` → viewing REQUESTED and a pending approval |
| `GET /v1/conversations/:id/viewings` | customer (own) / staff | viewings and their status |
| `GET /v1/approvals` | staff | pending approvals |
| `POST /v1/approvals/:id/decision` | staff | `{ decision: APPROVE\|REJECT, slots: [ISO...] }`; approving offers the slots |
| `POST /v1/viewings/:id/confirm` | customer (own) | `{ slot }`: one of the offered slots; availability is re-checked |
| `PUT /v1/consents` | customer | `{ channel: "CHAT", granted }`; revoking cancels queued follow-ups |
| `POST /v1/opportunities/:id/follow-ups` | staff | `{ text, dueAt }`; the worker sends it only if consent, deal status and frequency still allow |
| `POST /v1/opportunities/:id/takeover`, `/release` | staff | the AI stops replying while a broker has taken over |
| `POST /v1/opportunities/:id/broker-messages` | staff | `{ text }` + `Idempotency-Key`; only after takeover |
| `POST /v1/finance/mortgage` | anyone logged in | `{ priceFils, downPaymentPct, annualRatePct, termYears }` → estimate with assumptions |

Follow-ups are chat messages only; there are no live channels (email, WhatsApp). Also `GET /v1/consents`.

In the web UI: customers get "Request viewing", time picking, a mortgage estimate on each card, a follow-up consent checkbox and a notice when a broker takes over. Brokers get an approval queue on the pipeline, and on each opportunity: approve with times, take over / hand back, message the customer and schedule a follow-up.

### Personas

Replies are written in the voice of one of three personas, adapted from [hoangtng/real-estate-agents](https://github.com/hoangtng/real-estate-agents) (MIT, `third-party/real-estate-agents/`): Priya (Buyer's Agent, searches, mortgage, objections), Rajan (Investment Advisor, market questions from an investor) and Nadia (Market Analyst, other market questions). Every reply starts with a label such as "Nadia, Market Analyst (AI assistant)". A persona changes only the wording; figures and listings still come from code. The full original 12 agents and 12 skills are in `.claude/agents` and `.claude/skills` for Claude Code; they are US-specific and not used by the app.

#### Agentic replies (`CHAT_AGENT=openai`)

With `CHAT_AGENT=openai` the persona's full prompt (voice, mission, principles) runs as a tool-using agent: it decides whether to call `get_shortlist`, `mortgage_estimate`, `gross_yield` or `web_research`, then writes the reply (up to 5 model calls; `CHAT_AGENT_DAILY_LIMIT`, default 300 calls a day). The tools are read-only and fixed. A rate, term or rent is accepted only if the buyer typed it. Before a reply is shown, code checks that every figure came from the facts, a tool result or the buyer's own words, and that it has no links, promises or "I booked it" claims; otherwise the plain code-written answer is sent and the run trace says why (`agentFellBack`). Labels, source lists, mortgage assumptions and the demo-data note are added by code. Off by default.

### Opinion questions: web research

"Is it a good time to invest in Dubai?" cannot be answered from our listings. With `WEB_RESEARCH_PROVIDER=openai` in `.env` (uses `OPENAI_API_KEY` and `OPENAI_MODEL`; the model must support OpenAI's `web_search` tool; billed per search; `WEB_RESEARCH_DAILY_LIMIT`, default 50), the assistant searches the web and replies with a short summary plus its sources, labelled as "not my opinion, not financial advice, not verified". The default `mock` returns a fictional demo summary. A reply with no cited sources is discarded and the buyer gets the plain "I can't call the market" answer instead.

### Negotiation and closing (M6, staff only)

| Endpoint | What |
|---|---|
| `POST /v1/viewings/:id/complete` | the viewing happened; the deal becomes VIEWED |
| `POST /v1/opportunities/:id/offers` | `{ listingId, amountFils, expiresAt }` + `Idempotency-Key`: draft an offer (only for a viewed, still available listing) |
| `POST /v1/offers/:id/amend`, `/request-approval` | change the amount or expiry (cancels any approval); ask for approval |
| `POST /v1/approvals/:id/decision` | a **different** person approves or rejects the offer; the approval covers exactly that amount, listing, customer and expiry |
| `POST /v1/offers/:id/submit`, `/response` | record that you submitted the approved offer, then the seller's answer. **The system sends nothing to anyone.** |
| `POST /v1/opportunities/:id/documentation/start`, `GET .../documents`, `POST .../documents/:code` | checklist: PENDING, RECEIVED, VERIFIED, in that order |
| `POST /v1/opportunities/:id/transfer/start`, `/close` | every document verified, then `{ evidenceRef }` checked by the transfer verifier. Only the mock exists: references like `MOCK-TITLE-123456` verify |
| `POST /v1/opportunities/:id/hold`, `/lost` | put on hold (returns to where it was) or mark lost |

Offers expire by themselves: a timer in Postgres is swept by the worker every minute. The extra demo login is `manager-a@example.test`, the second pair of eyes for offers.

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

## Real providers (opt-in, billed)

Set in `.env`, then restart the API and worker. With nothing set, everything stays mocked and offline.

```sh
LLM_PROVIDER=openai
OPENAI_API_KEY=...
OPENAI_MODEL=...        # a model that supports strict JSON schema output
MAPS_PROVIDER=google
GOOGLE_MAPS_API_KEY=... # Geocoding API enabled
```

`pnpm test:smoke` calls the real services with those credentials, including the labeled evaluation set
(`packages/tools/src/eval-cases.ts`). Without credentials it skips.

- The model extracts requirements and writes a one-line opening. Code writes every price, listing and disclosure.
- If OpenAI fails or hits its cap, rules take over and a warning is logged. If Google fails, the reply says which search was unavailable.
- Emails and phone numbers are removed before a message is sent to the model.
- Market comparables stay mocked until a data agreement exists. Road travel times are not implemented.

## Adding a migration

Create `packages/db/migrations/00N_description.sql` (next number), then `pnpm build && pnpm db:migrate`.
Never edit a migration that has already been applied; add a new one instead.

## Not included

No API credentials, real customer data, live messaging, scraping or payments. External portal access and UAE compliance review remain unresolved (see `docs/security.md`).
