-- 003: customers, opportunities (deals), requirement versions, conversations, and workflow runs.
--
-- One buyer message = one "turn":
--   messages (USER)  ->  customer_preferences (new version, only if requirements changed)
--                    ->  workflow_runs (QUEUED, remembers the requirements version it was started for)
-- The worker runs the agents, then saves agent_tasks, recommendations and the ASSISTANT message.
-- Composite (tenant_id, id) foreign keys make cross-tenant links impossible.

ALTER TABLE listings ADD UNIQUE (tenant_id, id);

CREATE TABLE customers (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  user_id      uuid REFERENCES users(id),
  display_name text NOT NULL,
  language     text NOT NULL DEFAULT 'en',
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE opportunities (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenants(id),
  customer_id          uuid NOT NULL,
  broker_id            uuid REFERENCES users(id),
  stage                text NOT NULL DEFAULT 'NEW' CHECK (stage IN (
                         'NEW', 'QUALIFIED', 'RESEARCHING', 'SHORTLISTED', 'VIEWING_PROPOSED', 'VIEWING_CONFIRMED',
                         'VIEWED', 'NEGOTIATING', 'OFFER_PENDING_APPROVAL', 'OFFER_SUBMITTED', 'OFFER_ACCEPTED',
                         'DOCUMENTATION', 'TRANSFER_PENDING', 'CLOSED_WON', 'ON_HOLD', 'CLOSED_LOST')),
  requirements_version integer NOT NULL DEFAULT 0, -- latest customer_preferences.version
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
);

CREATE TABLE customer_preferences (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  opportunity_id uuid NOT NULL,
  version        integer NOT NULL CHECK (version > 0),
  requirements   jsonb NOT NULL, -- RequirementsDraft from packages/contracts
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (opportunity_id, version),
  FOREIGN KEY (tenant_id, opportunity_id) REFERENCES opportunities (tenant_id, id)
);

CREATE TABLE conversations (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  customer_id    uuid NOT NULL,
  opportunity_id uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, opportunity_id) REFERENCES opportunities (tenant_id, id)
);

CREATE TABLE messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  conversation_id uuid NOT NULL,
  role            text NOT NULL CHECK (role IN ('USER', 'ASSISTANT')),
  content         text NOT NULL,
  idempotency_key text,         -- set by the client; a retried request finds the first message
  run_id          uuid,         -- for ASSISTANT messages: the run that wrote it (FK added below)
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (conversation_id, idempotency_key), -- NULL keys never conflict
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES conversations (tenant_id, id)
);
CREATE INDEX messages_conversation_idx ON messages (conversation_id, created_at);

CREATE TABLE workflow_runs (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenants(id),
  opportunity_id       uuid NOT NULL,
  conversation_id      uuid NOT NULL,
  trigger_message_id   uuid NOT NULL,
  requirements_version integer NOT NULL,
  status               text NOT NULL DEFAULT 'QUEUED'
                         CHECK (status IN ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'SUPERSEDED')),
  outcome              text CHECK (outcome IN ('SHORTLIST', 'NO_MATCHES', 'SEARCH_FAILED', 'NEED_DETAILS', 'NOT_SUPPORTED')),
  attempts             integer NOT NULL DEFAULT 0,
  error                text,       -- an error CODE, never a raw message that could contain data
  created_at           timestamptz NOT NULL DEFAULT now(),
  started_at           timestamptz,
  finished_at          timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, opportunity_id) REFERENCES opportunities (tenant_id, id),
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES conversations (tenant_id, id),
  FOREIGN KEY (tenant_id, trigger_message_id) REFERENCES messages (tenant_id, id)
);
CREATE INDEX workflow_runs_opportunity_idx ON workflow_runs (opportunity_id, created_at);
CREATE INDEX workflow_runs_unfinished_idx ON workflow_runs (status) WHERE status IN ('QUEUED', 'RUNNING');

ALTER TABLE messages ADD FOREIGN KEY (tenant_id, run_id) REFERENCES workflow_runs (tenant_id, id);
-- A run writes at most one reply, even if it is retried.
CREATE UNIQUE INDEX messages_one_reply_per_run ON messages (run_id) WHERE role = 'ASSISTANT';

CREATE TABLE agent_tasks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  run_id      uuid NOT NULL,
  agent       text NOT NULL,
  status      text NOT NULL CHECK (status IN ('SUCCESS', 'PARTIAL', 'FAILED')),
  attempt     integer NOT NULL,
  duration_ms integer NOT NULL,
  error_code  text,
  summary     jsonb NOT NULL DEFAULT '{}', -- small, non-sensitive summary for traces
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, run_id) REFERENCES workflow_runs (tenant_id, id)
);
CREATE INDEX agent_tasks_run_idx ON agent_tasks (run_id);

CREATE TABLE recommendations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  run_id     uuid NOT NULL,
  listing_id uuid NOT NULL,
  rank       integer NOT NULL,
  score      numeric(5, 4) NOT NULL,
  coverage   numeric(5, 4) NOT NULL, -- share of ranking weight that had evidence
  evidence   jsonb NOT NULL,          -- score components + Evidence[]
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, listing_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES workflow_runs (tenant_id, id),
  FOREIGN KEY (tenant_id, listing_id) REFERENCES listings (tenant_id, id)
);
CREATE INDEX recommendations_run_idx ON recommendations (run_id, rank);

-- Same RLS policy as migration 002, on every new table.
GRANT SELECT, INSERT, UPDATE ON customers, opportunities, customer_preferences, conversations,
  messages, workflow_runs, agent_tasks, recommendations TO estateswarm_app;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['customers', 'opportunities', 'customer_preferences', 'conversations',
                           'messages', 'workflow_runs', 'agent_tasks', 'recommendations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
  END LOOP;
END $$;
