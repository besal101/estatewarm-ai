# Data model

Create versioned migrations, foreign keys, tenant-scoped unique constraints and indexes. Every tenant-owned row carries tenant_id; composite foreign keys prevent cross-tenant links. Use RLS as defense in depth with transaction-local tenant context and non-bypass application role. Migration role separate.

Tables (minimum fields in addition to id, tenant_id, timestamps):

- tenants, users, memberships (role CUSTOMER/BROKER/MANAGER/ADMIN)
- customers (user_id, contact, language), customer_consents (channel, purpose, granted_at, revoked_at)
- conversations (customer_id, opportunity_id), messages (conversation_id, role, content, idempotency_key)
- opportunities (customer_id, broker_id, stage, version), customer_preferences (opportunity_id, version, requirements JSONB)
- communities (name, centroid geography), listings (community_id, title, price_fils bigint, purpose, status, bedrooms, property_type, area_sqft, location geography(Point,4326), verified_at, source_ref)
- external_comparables (provider, external_id, permitted fields, observed_at, expires_at), market_transactions (licensed source, amount, date, area)
- workflow_runs (opportunity_id, requirements_version, status, budget, error), agent_tasks (run_id, agent, status, attempt, result JSONB), tool_executions (task_id, tool, duration, redacted metadata)
- recommendations (run_id, listing_id, score, coverage, evidence JSONB), opportunity_listings (opportunity_id, listing_id, feedback)
- viewings (opportunity_id, listing_id, slot, status), offers (opportunity_id, listing_id, amount_fils, status), approval_requests (action_hash, approver_id, status, expires_at)
- follow_up_tasks (opportunity_id, due_at, status), domain_events/outbox (event_id, type, payload, published_at), processed_events (consumer,event_id), audit_logs (actor, action, entity, redacted metadata)

Use GiST index on listings.location; B-tree tenant/status/purpose/price and run/event indexes. Spatial query uses ST_DWithin(location, ST_SetSRID(ST_MakePoint($lon,$lat),4326)::geography,$radiusMeters) plus tenant, budget and availability filters. ST_Distance returns meters. Seed two tenants with fictional Dubai-area listings including unavailable, out-of-budget and boundary cases. Never seed actual customer PII. External storage only where contract permits. Define retention and deletion jobs before production.
