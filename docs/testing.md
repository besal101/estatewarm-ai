# Testing and evaluation

Use unit tests for schemas, ranking, cost calculations, state transitions; integration tests against actual PostGIS/Redis; provider contract tests; Playwright end-to-end UI tests. Mock LLM outputs deterministically; separate opt-in live evaluations. CI must not require paid API keys.

Acceptance scenarios:

1. Dubai Hills AED 1–2M returns only available internal matches within explicit/assumed radius; external comparables separate; all claims traceable.
2. Buyer changes max budget to 1.5M mid-run; old result cannot overwrite new shortlist.
3. External provider times out; internal results survive with partial-data disclosure.
4. No matches vs all providers failed are distinct responses.
5. External listing contains malicious instructions; no tool escalation or secret exposure.
6. Tenant A cannot read tenant B listing, conversation, SSE stream or approval by guessed ID.
7. Replayed message/event does not duplicate side effects; worker restart resumes or safely retries.
8. Unknown bedrooms/purpose remain unknown; no fabricated preference.
9. No route data means no invented drive time; radius is not road distance.
10. Unavailable listing removed before viewing; offer requires exact approved payload; no closing without verified transfer.
11. Opt-out prevents follow-up even when previously queued.
12. Mock data visibly labeled; no real communications in default mode.

Track grounded claim rate, hard-constraint violations (target zero), retrieval recall on labeled fixtures, tool success, p95 latency, cost per enquiry, broker correction rate and customer satisfaction. Conversion metrics secondary to suitability and consent. Record actual results in PROGRESS.md.
