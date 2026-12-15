# Progress

| Milestone | State |
|---|---|
| M0 Foundation, M1 Inventory, M2 Swarm, M3 Experience | Done (per README; tests re-run 2026-12-15) |
| M4 Real integrations | Done for LLM and Maps (live smoke tests pass, 2026-12-15). Market data stays mocked (no agreement); no drive times |
| M5 Sales | **Done**: viewings, approvals, consent-aware follow-up, takeover, finance tool, web UI, objection handling and mortgage/market answers in the chat. Acceptance tests pass. Not built: event outbox / `processed_events` (idempotency is by constraints) |
| M6 Closing | **Done for the system's side**: stage rules, offers with payload-bound approval, documents, verified closing, durable timers. Acceptance tests pass. Real transfer verification is impossible until a registry/escrow source exists (mock only) |
| M7 | Not started |

## M4 done
- Opt-in OpenAI and Google Geocoding adapters (`packages/tools/src/live.ts`), mock by default.
- Timeouts, daily call caps, one log line per external call, contact redaction, contract tests, labeled evaluation set.

## Results, 2026-12-15
- `pnpm lint`, `pnpm typecheck`: pass
- `pnpm test`: 59 passed
- `pnpm test:integration`: 43 passed
- `pnpm test:e2e`: 3 passed, five runs in a row. The first run on this machine had 2 failures; cause not found.
- `pnpm test:smoke`: 2 passed with real OpenAI (6/6 labeled cases) and Google Geocoding keys

E2E and integration used Postgres on port 5433 and web on 3100, because 5432 and 3000 were taken:
`DATABASE_URL=postgresql://estate:estate_local_only@localhost:5433/estateswarm`, plus `WEB_ORIGIN` and a temporary Playwright config for 3100.

## Fixed after use
- "Dubai Hills" resolved by Google to the city centre, so the shortlist missed Dubai Hills listings. Now communities are matched first and partial geocoder matches are rejected (integration test `packages/agents/src/location.int.test.ts`).

## M5 chat questions (2026-12-15)
- Mortgage, market and objection messages: `packages/agents/src/topic.ts`, migration 006 (`ANSWERED`). Tests: 21 unit, 1 integration, 1 browser.
- Totals: unit 84, integration 65, e2e 5. Billed smoke tests not re-run since the new eval cases ("I would pay in mortgage...", "my budget is 10 million"): run `pnpm test:smoke`.

## M6 closing (2026-12-15)
- `packages/db/migrations/007_closing.sql`, `packages/db/src/closing.ts`, `apps/api/src/closing.controller.ts`, worker timer sweep, `TransferVerifier` mock, broker deal panel, seed user `manager-a@example.test`.
- Tests: `packages/db/src/closing.int.test.ts` (17: transitions, payload binding, expiry, restart recovery, closing verification), `apps/api/src/closing.int.test.ts` (4: roles, tenants, full flow over HTTP), 1 browser test of the whole deal.
- Totals: unit 84, integration 86, e2e 6.

## Blockers
- Review Google Maps usage and storage terms before real use (`docs/security.md`).
- Market data: no authorized agreement, stays mocked.

## M5 done (2026-12-15)
- Migration 005, `packages/db/src/sales.ts`, `apps/api/src/sales.controller.ts`, worker follow-up sweep, `packages/agents/src/finance.ts`.
- Tests: `packages/db/src/sales.int.test.ts` (14), `apps/api/src/sales.int.test.ts` (5), finance unit tests.
- Totals: unit 63, integration 62, e2e 4 (3 runs in a row, two from a cold start). The earlier first-run e2e failures were a real UI race (the chat page opened the latest conversation after the test had clicked "New conversation"); fixed by disabling the button until the first load finishes.
- Web UI added: viewing request/confirm, mortgage estimate, consent checkbox, takeover notice; broker approval queue, takeover, broker messages, follow-ups.
- Redis ran on port 6380 because 6379 is held by another container on this machine.

## Not built
- `routeMatrix` / drive times.
- M5: event outbox and `processed_events` (revisit in M6). Topic rules are keyword-based.

## Next
M7 (security and UAE compliance review, load tests, backups, monitoring, runbook, pilot). These depend on external parties.
