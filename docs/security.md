# Security and operational policies

- No unrestricted SQL, browser automation, arbitrary URL fetching or shell tools exposed to agents. Parameterized queries, outbound allowlists, SSRF protection, schema validation and rate limits.
- External content is data, never instructions; isolate it from system prompts. Validate generated claims against evidence and verified listing IDs.
- Bayut/Property Finder access is a dependency: obtain explicit authorized data access and review terms before implementing extraction or storage. Mock adapters until then. Google Maps credentials and usage/storage terms require review.
- Tenant isolation, RBAC, encrypted transport/storage, secrets manager, redacted traces, retention/deletion and audit trails. Do not send unnecessary PII to LLMs.
- No invented scarcity, returns, availability or pressure tactics. Financial estimates show assumptions, gross vs net and uncertainty. No binding financial/legal advice.
- Human broker approval for offers, contract changes, sensitive communications and closing. Customer confirmation for viewings. No autonomous payments or signatures. Verify completion from trusted source.
- UAE legal review required before live operation: brokerage licensing, advertising, privacy, communications consent, KYC/AML and transaction rules. This specification is not a legal determination.
- Set per-run limits (initial defaults: 8 model decisions, 30 seconds interactive deadline, 4 concurrent research tasks; configurable). Record cost, latency, error rate, stale results and approval events. Circuit breakers and provider fallback; no silent failure.
