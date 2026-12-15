-- 005: sales (M5): consent, viewings, approvals, follow-ups, broker takeover, audit log.
-- Same tenant rules as 003: composite foreign keys + RLS on every table.

-- While true, the AI does not reply; a broker is handling the conversation.
ALTER TABLE opportunities ADD COLUMN ai_paused boolean NOT NULL DEFAULT false;

-- A broker can write in the chat after taking over.
ALTER TABLE messages DROP CONSTRAINT messages_role_check;
ALTER TABLE messages ADD CONSTRAINT messages_role_check CHECK (role IN ('USER', 'ASSISTANT', 'BROKER'));
ALTER TABLE messages ADD COLUMN author_id uuid REFERENCES users(id); -- set for BROKER messages
-- A retried broker request writes one message (the key is per conversation, like customer messages).

CREATE TABLE customer_consents (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  customer_id uuid NOT NULL,
  channel     text NOT NULL CHECK (channel IN ('CHAT', 'EMAIL', 'WHATSAPP')),
  purpose     text NOT NULL DEFAULT 'FOLLOW_UP',
  granted_at  timestamptz,
  revoked_at  timestamptz,  -- consent is active only when granted_at is set and revoked_at is null
  UNIQUE (tenant_id, customer_id, channel, purpose),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
);

CREATE TABLE viewings (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  opportunity_id  uuid NOT NULL,
  listing_id      uuid NOT NULL,
  status          text NOT NULL DEFAULT 'REQUESTED'
                    CHECK (status IN ('REQUESTED', 'PROPOSED', 'CONFIRMED', 'REJECTED', 'CANCELLED')),
  slots           jsonb NOT NULL DEFAULT '[]', -- ISO timestamps the broker offered
  confirmed_slot  timestamptz,
  cancel_reason   text,                        -- a code, e.g. LISTING_UNAVAILABLE
  idempotency_key text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (opportunity_id, idempotency_key),
  FOREIGN KEY (tenant_id, opportunity_id) REFERENCES opportunities (tenant_id, id),
  FOREIGN KEY (tenant_id, listing_id) REFERENCES listings (tenant_id, id)
);
-- One live viewing per deal and listing: a replayed request cannot book it twice.
CREATE UNIQUE INDEX viewings_one_live ON viewings (opportunity_id, listing_id)
  WHERE status IN ('REQUESTED', 'PROPOSED', 'CONFIRMED');

-- A human decision on a sensitive action. The decision binds to payload_hash (see sales.ts).
CREATE TABLE approval_requests (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  opportunity_id uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('VIEWING')),
  payload        jsonb NOT NULL,
  payload_hash   text NOT NULL,
  status         text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED')),
  expires_at     timestamptz NOT NULL,
  decided_by     uuid REFERENCES users(id),
  decided_at     timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, opportunity_id) REFERENCES opportunities (tenant_id, id)
);
CREATE INDEX approval_requests_pending_idx ON approval_requests (tenant_id, created_at) WHERE status = 'PENDING';

CREATE TABLE follow_up_tasks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  opportunity_id  uuid NOT NULL,
  conversation_id uuid NOT NULL,
  channel         text NOT NULL CHECK (channel IN ('CHAT')), -- no live channels in the MVP
  text            text NOT NULL,
  due_at          timestamptz NOT NULL,
  status          text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SENT', 'BLOCKED', 'CANCELLED')),
  reason          text,                                      -- why it was blocked or cancelled
  created_by      uuid NOT NULL REFERENCES users(id),
  sent_at         timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, opportunity_id) REFERENCES opportunities (tenant_id, id),
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES conversations (tenant_id, id)
);
CREATE INDEX follow_up_tasks_due_idx ON follow_up_tasks (due_at) WHERE status = 'PENDING';

CREATE TABLE audit_logs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  actor_user_id uuid,            -- null when the system acted
  action        text NOT NULL,
  entity        text NOT NULL,
  entity_id     uuid NOT NULL,
  metadata      jsonb NOT NULL DEFAULT '{}', -- codes and ids only, never message text or contact details
  created_at    timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON customer_consents, viewings, approval_requests, follow_up_tasks TO estateswarm_app;
GRANT SELECT, INSERT ON audit_logs TO estateswarm_app; -- append only
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['customer_consents', 'viewings', 'approval_requests', 'follow_up_tasks', 'audit_logs'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
  END LOOP;
END $$;
