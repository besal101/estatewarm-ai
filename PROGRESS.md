# Progress

## PROV search and faster calls, 2026-12-16

- Loaded a complete, minimized scan into an isolated loopback database. Repeated the import with stable references. Of 32,435 records, 4,306 were approved and 4,248 searchable. Excluded 37 without a community, 13 without annual rental terms, seven without public prices and one without property type. The brokerage confirmed blank currency means AED. This applied to 2,087 indexed records.
- Added `PROV_LOCAL=true pnpm prov:sync` for an approved-only refresh via the PROV listings MCP. The original inventory came from a real authorized scan. Verified the new refresh command’s authorization and MCP logic with synthetic responses, including invalid state, duplicate pages, updated prices, withdrawals and stale snapshots. Running a new live refresh needs account sign-in. No refresh credentials are retained.
- Verified all 4,248 references across 177 combinations of area and offering. A read-only local graph search ranked 3,292 Dubai sale listings in 222 ms, five two-bedroom apartments in Dubai Hills under AED 2M in 8 ms, and twelve Business Bay offices under AED 10M in 5 ms. These single-run measurements exclude models, speech, persistence and browser overhead. Verified a demo account cannot access PROV inventory.
- The final live OpenAI browser call used generated English speech. Provisional results appeared during speech. First playback started 2.72 and 2.29 seconds after input ended. Barge-in stopped playback in 129 ms. The second request narrowed 52 matches to five. Listened to the recording and verified the location, asking price and size against the ranked listing. Checked the five-result dialog at 390 px. A prior attempt generated unrelated narration. The API now checks the output transcript against its script and allows one bounded pre-playback retry.
- On a separate mock-provider database, `pnpm build`, `pnpm lint`, `pnpm typecheck`, `pnpm test` (141), `pnpm test:integration` (99) and `CI=1 pnpm test:e2e` (10) passed.
- Next for shared deployment are a secure brokerage login, managed provider authorization for scheduled refresh, consented device testing and an authorized geocoded feed. Availability remains snapshot-based and locations are matched by name. Local development access stays off by default.

## Interruptible OpenAI voice, 2026-12-16

- Ran the API and worker with live OpenAI extraction, specialist decisions, consultant, transcription and speech on an isolated seeded stack. The development inventory, comparisons and local map remain fictional. Research ran concurrently and the role labels in the workflow and conversation now describe tasks. The customer can interrupt during spoken playback. The call uses WebRTC for input, a server-owned Realtime WebSocket for output and the existing idempotent chat route for final turns.
- Verified a two-turn live browser call with generated English speech. Both turns had three model-based specialist decisions and one model-generated consultant reply. The first search returned four homes. Speaking over the first answer stopped audio in 132 ms and the two-bedroom correction returned two matches. An earlier live recording exposed ambiguous pronunciation of grouped digits. Added explicit place values, tested six speech examples and checked the final recording by ear.
- Final recording timings were roughly 8.7 and 8.2 seconds from the end of speech to the first audible reply. Provisional matches appeared before each turn ended. These are individual observations, not service targets. Next, measure latency across a larger sample and evaluate hardware echo cancellation. No physical microphone or customer data was used in the live OpenAI test.
- Verified `pnpm build`, `pnpm lint`, `pnpm typecheck`, `pnpm test` (122), `pnpm test:integration` (98), and `CI=1 pnpm test:e2e` (10) with mock providers and temporary PostGIS and Redis. No changes to the database schema. The separate PROV inventory scan was read-only and no company data or OAuth credentials were put into the demo, tests or repository.

## Live property calls and commercial agents, 2026-12-16

- Added an opt-in OpenAI transcription session, browser speech detection, item-matched final transcripts, optional on-device speech, mute, hang-up and a mic-free demo. Voice previews read tenant inventory and run local graph decisions before a single saved turn. Redis limits session issuance and preview frequency. The committed run follows normal broker takeover and supersession rules.
- Added parallel sales, finance and investment decisions after ranking. The buyer can inspect the assumptions, and staff can see the latest handoff in the opportunity view. New calculated outputs use code and the buyer’s inputs. No migration or new package was needed.
- Tested with isolated PostGIS on 15433 and Redis on 16380. The final run passed `pnpm build`, `pnpm lint`, `pnpm typecheck`, `pnpm test` (116), `pnpm test:integration` (98) and `CI=1 pnpm test:e2e` (10). Tests cover scope, no draft writes, invalid credentials, microphone denial, synthetic audio, speech pauses, corrected and duplicate completion events, follow-ups and cleanup. A stale build missed the new preview card in an earlier check. Rebuilding and rerunning all checks passed.
- Verified the local preview offers Start call. A recorded scripted demo made zero credential requests. Its ten local preview requests took 16–135 ms. The final reply became visible about 0.95 seconds after submission during recording. This is a single offline sample with mock downstream providers.
- Live transcription is enabled in the local ignored environment by request. No microphone, live provider or billed session was used in verification. Next, measure a consented live call in quiet and noisy rooms, test provider quotas and perform concurrent tenant load checks before a pilot.

## Animated customer workspace, 2026-12-16

- Added an interactive diagram with fictional team portraits, parallel handoffs, source counts, selection focus, ranking scores, local replay, earlier workflow inspection and a typewriter reveal of the validated response. The buyer sees allowlisted summaries. Full traces remain restricted to staff.
- Verified the desktop layout and a 390 px mobile viewport. The first browser run matched two controls for Preferences. Updated the test to target the navigation button exactly.
- Final mock run on temporary PostGIS and Redis passed `pnpm build`, `pnpm lint`, `pnpm typecheck`, `pnpm test` (108), `pnpm test:integration` (97) and `CI=1 pnpm test:e2e` (7). No live provider calls.
- Older runs can only display the facts recorded when they ran. The response animation plays after validation. Next, check the workspace with longer replies during an approved live evaluation.

## Customer chat swarm, 2026-12-16

- Every eligible turn runs inventory, geo and market concurrently. Opinion research joins when relevant. The broker trace and customer progress include ranking. The consultant explains the leading option and suggests a broker-reviewed viewing.
- With `CHAT_AGENT=openai`, separate model calls can choose an explanation focus for each nonempty source. Ranking and calculations remain deterministic. A timed-out analyst falls back to rules. No new dependencies or migrations.
- Verified with mock providers on temporary local PostGIS (15433) and Redis (16380). `pnpm build`, `pnpm lint` and `pnpm typecheck` passed. `pnpm test` passed 107 tests, `pnpm test:integration` passed 97 and `CI=1 pnpm test:e2e` passed 6. Tests include a concurrency barrier, one shared location lookup, one rank and reply, failed web and analyst calls, and radius enforcement during a nearby-search failure.
- No billed smoke tests were run. Next, measure specialist latency and response quality on the evaluation set before pilot use. Market comparables still require an authorized data source.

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
