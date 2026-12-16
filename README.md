# EstateSwarm AI

Multi-tenant, agentic real-estate sales platform. See `project.md` for the mission and `docs/` for the specification.
Progress per milestone is in `PROGRESS.md`. Seed listings and market comparables are fictional. The example configuration uses mock providers.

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
  tools/      Provider interfaces + mocks: LLM (extract/respond), specialist analysis, maps, market comparables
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

### Private PROV inventory

Run the setup steps first with a local PostGIS database and Redis. Use a separate development database for CRM data. Keep all secrets in the server environment. In each app shell use the same `DATABASE_URL` and `REDIS_URL`. Use a local origin matching the running web app exactly.

```sh
export PROV_LOCAL=true WEB_ORIGIN=http://localhost:3000
pnpm build
pnpm db:migrate
pnpm prov:sync
```

Follow the local connection link printed in the terminal. Sign into PROV and approve the listings scope. The authorization code uses PKCE and a one-time loopback callback. The CLI holds the access token in memory and calls only `listing_search`. It reads all approved pages in batches of 100. No CRM contacts, staff details, free-text descriptions, credentials or raw API payloads are stored by the importer.

Use the three Run commands, binding the web app to loopback with `pnpm --filter @estateswarm/web dev --hostname 127.0.0.1`. Open the matching localhost address and choose **Search PROV listings**. Access requires development mode, the configured local web origin and a loopback connection. Anyone who can use this local workspace can access its inventory. Keep it on a trusted machine. Shared deployments need identity and role provisioning for each brokerage.

Repeat `pnpm prov:sync` to refresh. Each complete scan updates prices and marks missing references withdrawn in one transaction. A failed authorization, inconsistent page count, duplicate reference, empty scan or older scan leaves the prior inventory intact. Reopen the workspace to see updated totals. Calls search the local snapshot. Confirm availability with the brokerage before offering a property.

- Blank currency codes default to AED by the brokerage’s convention. Other currencies, missing prices, prices on application, missing community or type, and rentals without annual terms are excluded. Sizes are rounded to square feet. Rent is per year.
- Residential search is the default. Explicit office, shop, retail and warehouse searches use the commercial inventory. Names such as Dubai Hills and JVC resolve to their recorded communities. The cards show PROV reference numbers when expanded. Open **View all matches** to browse beyond the three leading options.
- The feed contains no coordinates. Searches use city, community and building names. A hard radius prompts clarification. Say “search by community” to clear it. The market task checks asking prices for context. Direct comparisons require at least three other offers in the same community with matching type and bedroom count. The ranking excludes distance, demo data and asking prices as a proxy for independent valuations.
- Real OpenAI processing is opt-in as described below. Partial speech previews use local lookup. When enabled, the selected listing facts such as building, price, bedrooms and size can be processed by the configured models. The voice service also processes the caller’s audio. No viewing requests are sent to PROV.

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
   supervisor → inventory + geo + market in parallel → deterministic ranking → sales + finance + investment in parallel → consultant.
3. Before saving the shortlist and reply, it re-checks the requirements version. If the buyer changed
   their requirements meanwhile, the run is SUPERSEDED and publishes no reply.

Every message goes through the supervisor. Once the buyer has supplied an area and a buy or rent intent, every turn refreshes all three sources. The two location-dependent branches share one lookup. The community query checks the radius independently. A market opinion question adds one parallel web lookup. Ranking waits for the selected branches, removes duplicates, checks hard constraints and scores internal listings. Web content cannot affect scores. Only the consultant speaks to the buyer.

To try it offline, use the seeded customer and send “I want to buy near Dubai Hills for AED 1–2 million.” Then ask “What would the monthly payment be at 5% over 25 years?” and “Will prices rise?” The broker trace should show the three branches followed by one `rank`, the three commercial decisions and one `consultant` on each turn. The last turn also includes `web`. Incomplete searches ask for missing details. Selling still requires a broker.

### See the team work

1. Sign in as **Demo Customer A**, open **New chat** and choose the Dubai Hills example. The workflow uses your saved criteria and live task events.
2. Select a portrait to see that step’s result, elapsed time and selected focus when available. The **Ranking** step shows scores for the leading properties and explains the weights. **Replay** animates the latest completed run locally without making another request to a provider. Earlier replies have a history button.
3. Open a property row to see its evidence or request a viewing. **Shortlist** shows the current homes. **Preferences** contains the editable filters and chat follow-up consent.

The portraits represent fictional AI roles. The property illustrations are representative demo imagery. The UI animates an already validated reply, so partial model output is never shown to the buyer. The animation pace is independent of actual task duration. Use **Skip** or the system’s reduced motion preference to see the result immediately after the run completes.

### Voice calls and live previews

After setup, open **New chat → Voice call → Try demo** to see a scripted turn. It saves the example in this conversation without using a microphone. The normal message pipeline runs for the final text. For a fully offline demo, run the API and worker with the mock configuration below.

```sh
export LLM_PROVIDER=mock CHAT_AGENT=off MAPS_PROVIDER=mock WEB_RESEARCH_PROVIDER=mock VOICE_PROVIDER=mock
pnpm build
# Start the three processes listed under Run in separate shells with those variables.
```

For live calls, keep `OPENAI_API_KEY` server-side in the ignored `.env` and run the following in the API and worker shells after the build. Both services need the same configuration. The example uses a local map and fictional comparables. OpenAI services are billable, including the final message of a scripted demo if the live chat providers are enabled.

```sh
export VOICE_PROVIDER=openai LLM_PROVIDER=openai CHAT_AGENT=openai OPENAI_MODEL=gpt-4o-mini
export WEB_RESEARCH_PROVIDER=openai MAPS_PROVIDER=mock TASK_TIMEOUT_MS=10000 RUN_DEADLINE_MS=40000
# In the API terminal
pnpm --filter @estateswarm/api start
# In the worker terminal
pnpm --filter @estateswarm/worker start
```

Use the web command under Run. The browser needs HTTPS or localhost, microphone permission, WebRTC and Web Audio. With development login, billable credentials are restricted to loopback connections. Keep development services private. The other providers have independent settings.

Select **Voice call → Start call**. Audio goes directly to OpenAI for [Realtime transcription](https://developers.openai.com/api/docs/guides/realtime-transcription) and incurs provider charges. EstateSwarm stores the final message and decision trace. It does not store audio or partial text. Each turn starts with the saved criteria, then refreshes previews as English speech adds information. A new search needs buy or rent intent and an area. Try “Buy near Dubai Hills under two million”, then “What is the mortgage at five percent for twenty five years?” or “I expect rent of ninety thousand a year.” Provide the rate and term together. Numbers are illustrations. The mortgage defaults to 20% down if omitted and includes an assumed 4% transfer fee for upfront costs. Gross yield uses the supplied rent before costs.

- A pause of about 480 ms or **Finish turn** commits audio. The browser waits for a matching final transcript and submits it once. The mic reopens once the server accepts the saved turn. For straightforward searches, the first ranked listing can be spoken while the specialists and written reply finish. The server checks the current turn, price and status, then compares the opening transcript against the script before playback. There is one quota-limited retry before any audio is delivered. Other turns wait for the verified answer. The spoken summary and written analysis may use different wording. Talk over the AI voice to interrupt, select **Skip reply** or disable voice output. Headphones help reduce echo. The API uses [OpenAI Realtime](https://developers.openai.com/api/docs/guides/realtime-conversations) with `gpt-realtime-2.1-mini` and the Marin voice to speak the consultant's short answer. Availability and latency depend on the provider and network. The written reply remains available if speech fails.
- **Mute** discards the current draft. **End call**, leaving the page, hiding the tab or losing the connection releases the microphone. Already submitted turns can finish in chat. The UI limits turns to 45 seconds and calls to 15 minutes.
- Previews use read-only tenant inventory. Seed workspaces use fictional comparables. The private PROV workspace uses recorded asking prices. They can differ from the final run, which uses the configured providers and rechecks availability. Only final cards allow viewing requests. The broker detail page shows the latest recommended next step and calculations.
- The API throttles previews and session creation in Redis across replicas. `VOICE_DAILY_LIMIT` defaults to 50 session attempts per tenant in a 24-hour window. This limits credential issuance. Set provider-side spend controls separately. A credential expires after 60 seconds for connection setup. Active connections can outlast credentials.
- Before production, use production authentication, set approved retention and disclosure policies, connect authorized listing and comparable feeds, measure real network latency and tune speech detection with consented calls. This feature is a browser call. Phone network routing is outside its scope.

Run the automated suite against an isolated seeded database and Redis with the mock variables above. These tests simulate transcript events and the microphone.

```sh
pnpm build
pnpm lint
pnpm typecheck
pnpm test
pnpm test:integration
CI=1 pnpm test:e2e
```

### Chat API (M3)

| Endpoint | Who | What |
|---|---|---|
| `GET /v1/conversations/:id/voice` | owning customer | Check whether microphone transcription is enabled |
| `POST /v1/conversations/:id/voice/session` | owning customer | `{ consent: true }` issues a short-lived OpenAI credential |
| `POST /v1/conversations/:id/voice/speech` | owning customer | `{ runId }` streams the latest completed voice answer as 24 kHz mono PCM16. Arbitrary scripts are rejected. |
| `POST /v1/conversations/:id/voice/preview` | owning customer | `{ text }` returns provisional criteria, steps and up to three matches |
| `POST /v1/dev/login` | anyone (dev only) | `{ email }` → token for a seeded user |
| `POST /v1/conversations` | customer | start a conversation |
| `GET /v1/conversations[/:id]` | customer (own) / staff | list, or current requirements + latest run ids |
| `GET /v1/conversations/:id/messages` | customer (own) / staff | messages |
| `POST /v1/conversations/:id/messages` | customer | `{ text }` + `Idempotency-Key` header → 202 `{ runId }` |
| `POST /v1/conversations/:id/preferences` | customer | `{ patch: { maxBudgetFils, bedrooms, ... } }` + `Idempotency-Key` → 202 |
| `GET /v1/runs/:id` | customer (own) / staff | status, shortlist, evidence and sanitized workflow steps (staff also get raw task traces) |
| `GET /v1/runs/:id/events` | customer (own) / staff | SSE progress; send `Last-Event-ID` to resume |
| `GET /v1/opportunities[/:id]` | staff | pipeline; detail with requirement history, messages, run traces |

### Questions in the chat (M5)

Topic rules in `packages/agents/src/topic.ts` guide the answer. The default offline behaviour is shown below.

| Buyer says | What happens |
|---|---|
| "What is the mortgage procedure?" | A general overview of the steps. With a rate and term ("5% over 25 years", optionally "30% down") it computes monthly payments for what they were last shown, with assumptions. Without them it asks; it never invents a rate. |
| "Is Dubai a good market for investment?" | Shows a labelled, sourced summary when available. No return is promised. |
| "Too expensive" / "too far" / "too small" | Re-orders the options the buyer already qualifies for (cheapest / closest / largest first). The budget is never widened automatically. |

Mortgage, listing and market questions can finish as `ANSWERED` after ranking when the requirements and top three IDs in order are unchanged. The UI keeps the existing cards. Changed results replace the shortlist. Unrecognized phrasing gets the normal search flow.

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

Replies are written in the voice of one of three personas, adapted from [hoangtng/real-estate-agents](https://github.com/hoangtng/real-estate-agents) (MIT, `third-party/real-estate-agents/`): buyer's agent for searches, mortgage and objections, investment advisor for investor questions and market analyst for other market questions. The UI labels each task and result. The answer includes an AI disclosure. The persona changes wording while the graph controls figures and listings. The full original 12 agents and 12 skills are in `.claude/agents` and `.claude/skills` for Claude Code; they are US-specific and not used by the app.

#### Agentic replies (`CHAT_AGENT=openai`)

With `CHAT_AGENT=openai`, the inventory, geo and market branches each run a separate AI analyst when they have data. Each sees the redacted message, limited search criteria and up to 50 numeric observations. The analyst selects a source-specific focus for the explanation. Inventory considers budget or space, geo considers distance or radius, and market considers price per square foot or sample size. The broker trace records the focus and whether the decision came from the model, rules or fallback. A failed analyst leaves the retrieved data available for ranking.

The consultant gets the top three and the reasons for the first pick. Read-only tools support mortgage and yield estimates and reading the opinion summary already retrieved. Code supplies the amounts, disclosures and viewing invitation. The agent cannot book a viewing. A reply that omits both the first listing's title and price, uses unsupported figures or fails other text checks falls back to the template. These checks are heuristic.

The specialists and consultant share `CHAT_AGENT_DAILY_LIMIT` (300 model calls per worker by default). Budget for up to three analyst calls and three consultant calls per search, with two consultant calls on opinion searches. With no search the consultant can use up to five calls. Extraction and web research have separate quotas. The default `CHAT_AGENT=off` uses rules and templates. For tests on a machine with live settings, override providers in the shell before running the checks.

```sh
export LLM_PROVIDER=mock MAPS_PROVIDER=mock WEB_RESEARCH_PROVIDER=mock CHAT_AGENT=off
pnpm build
pnpm test
pnpm test:integration
pnpm test:e2e
```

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
CHAT_AGENT=openai       # optional specialists and tool-using consultant
OPENAI_API_KEY=...
OPENAI_MODEL=...        # a model that supports strict JSON schema output
MAPS_PROVIDER=google
GOOGLE_MAPS_API_KEY=... # Geocoding API enabled
```

`pnpm test:smoke` calls the real services with those credentials, including the labeled evaluation set
(`packages/tools/src/eval-cases.ts`). Without credentials it skips.

- With only `LLM_PROVIDER=openai`, the model extracts requirements and can write a one-line opening. Enable `CHAT_AGENT=openai` for specialist calls and a model-written reply.
- If OpenAI fails or hits its cap, rules take over and a warning is logged. If Google fails, the reply says which search was unavailable.
- Emails and phone numbers are removed before a message is sent to the model.
- Market comparables stay mocked until a data agreement exists. Road travel times are not implemented.

## Adding a migration

Create `packages/db/migrations/00N_description.sql` (next number), then `pnpm build && pnpm db:migrate`.
Never edit a migration that has already been applied; add a new one instead.

## Not included

No API credentials, real customer data, live messaging, scraping or payments. External portal access and UAE compliance review remain unresolved (see `docs/security.md`).
