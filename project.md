# EstateSwarm AI

## Mission

Build a multi-tenant, agentic real estate sales platform that helps buyers discover suitable properties and assists licensed brokers from enquiry through verified transaction completion. Optimize buyer suitability and informed decisions, not conversion at any cost.

## Example journey

Buyer: “I want to buy near Dubai Hills for AED 1–2 million.” Extract intent, currency, budget and location; leave unknown bedrooms, purpose and financing unset. Propose a configurable 5 km radius, clearly identified as an assumption. Search internal PostgreSQL inventory, authorized external comparables and nearby inventory concurrently where dependencies permit. Resolve location before spatial search; enrich candidates with road travel times after discovery. Merge, deduplicate, verify, rank, and present three options with evidence. Ask one or two relevant qualification questions. Persist preferences and resume on subsequent messages. Coordinate viewing, broker-approved offers, documentation and verified closing. Never fabricate listings or claim an external action succeeded without confirmation.

## Stack and boundaries

TypeScript strict mode, pnpm/Turborepo, Next.js customer and broker UI, NestJS API and worker, PostgreSQL/PostGIS, optional pgvector, Redis/BullMQ, LangGraph.js for bounded per-turn decisions, Zod contracts, SSE for progress. Use native tools initially; MCP is optional. Temporal is a later replacement for durable deal timers, not a second owner of the same workflow. Choose compatible stable versions and commit lockfile. Use provider adapters for LLM, maps, market data and communications.

## MVP

Five specialized agents: requirements, inventory, geospatial, market research, sales consultant; one supervisor. Seed fictional listings; mock external, maps and LLM adapters for deterministic offline tests. Implement actual PostGIS search, ranking, conversation persistence, agent traces and broker dashboard. Real LLM and Maps adapters enabled only with configuration. No external scraping, live messaging, binding offers or payments in MVP.

## Full product

Add financial analysis, qualification, objection handling, viewing, follow-up, negotiation, compliance and closing agents in later milestones. One customer-facing consultant; other agents return typed results. Broker takeover and approvals are mandatory for sensitive actions.

## Source of truth

Read AGENTS.md, docs/architecture.md, docs/contracts.md, docs/data.md, docs/security.md, docs/roadmap.md and docs/testing.md before coding. Where specs conflict, security and explicit user requirements take precedence. Record decisions in docs/decisions.md. Do not claim unimplemented functionality is complete.
