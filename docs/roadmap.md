# Implementation milestones

M0 Foundation: initialize pnpm workspace, Turborepo, apps/web, apps/api, apps/worker, packages/contracts, packages/db, packages/agents, packages/tools, packages/orchestration, packages/config. Add lint/typecheck/test/build scripts, CI, Docker Compose, migrations, seed, health checks and README. Acceptance: clean install/build and local DB/Redis health, migration and seed succeed.

M1 Inventory: implement auth/tenant scope, requirements contracts, listing repository and PostGIS search, mock maps and market providers. Acceptance: budget/radius/availability and tenant tests pass.

M2 Swarm: implement five agents and supervisor, LangGraph state, fan-out/fan-in, timeout and partial failure, evidence, ranking, persisted runs, requirement version checks. Acceptance: Dubai Hills fixture produces grounded shortlist; failure and stale-run tests pass.

M3 Experience: customer chat, SSE progress, listing cards, preference edits, broker dashboard and traces. Acceptance: end-to-end enquiry, follow-up and revised budget work; reconnect does not duplicate messages.

M4 Real integrations: opt-in LLM and Google Maps adapters, authorized market data only if agreement exists; quotas, observability, evaluation suite. Acceptance: provider contract tests, explicit integration smoke tests with configured credentials, mock mode still works.

M5 Sales: viewing proposal/confirmation, consent-aware follow-up, objection and finance tools, approvals and broker takeover. Acceptance: duplicate events do not duplicate appointments or messages; unauthorized actions blocked.

M6 Closing: negotiation, offer approval, documentation checklist, verified transfer, durable timers (evaluate Temporal migration). Acceptance: state transitions, approval payload binding, restart recovery and closing verification tested.

M7 Pilot: security review, UAE compliance review, load testing, backups/restore, monitoring, incident runbook and human broker pilot. No production launch before external access and legal dependencies resolved.
