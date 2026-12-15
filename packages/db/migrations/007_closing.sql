-- 007: negotiation, offers, documentation checklist, verified transfer, durable timers (M6).
-- Nothing here talks to a seller, a registry or a bank: these tables record what humans did and enforce the rules.

ALTER TABLE opportunities ADD COLUMN stage_before_hold text; -- where ON_HOLD returns to

ALTER TABLE viewings DROP CONSTRAINT viewings_status_check;
ALTER TABLE viewings ADD CONSTRAINT viewings_status_check
  CHECK (status IN ('REQUESTED', 'PROPOSED', 'CONFIRMED', 'REJECTED', 'CANCELLED', 'COMPLETED'));

ALTER TABLE approval_requests DROP CONSTRAINT approval_requests_kind_check;
ALTER TABLE approval_requests ADD CONSTRAINT approval_requests_kind_check CHECK (kind IN ('VIEWING', 'OFFER'));
ALTER TABLE approval_requests DROP CONSTRAINT approval_requests_status_check;
ALTER TABLE approval_requests ADD CONSTRAINT approval_requests_status_check
  CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'INVALIDATED')); -- INVALIDATED: the offer changed after the decision was requested

CREATE TABLE offers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  opportunity_id  uuid NOT NULL,
  listing_id      uuid NOT NULL,
  customer_id     uuid NOT NULL,
  amount_fils     bigint NOT NULL CHECK (amount_fils > 0),
  expires_at      timestamptz NOT NULL,
  status          text NOT NULL DEFAULT 'DRAFT' CHECK (status IN
                    ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SUBMITTED', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'WITHDRAWN')),
  approval_id     uuid,
  created_by      uuid NOT NULL REFERENCES users(id),
  idempotency_key text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (opportunity_id, idempotency_key),
  FOREIGN KEY (tenant_id, opportunity_id) REFERENCES opportunities (tenant_id, id),
  FOREIGN KEY (tenant_id, listing_id) REFERENCES listings (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, approval_id) REFERENCES approval_requests (tenant_id, id)
);
-- One open offer per deal and listing.
CREATE UNIQUE INDEX offers_one_open ON offers (opportunity_id, listing_id)
  WHERE status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SUBMITTED');

CREATE TABLE document_items (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  opportunity_id uuid NOT NULL,
  code           text NOT NULL,
  status         text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'RECEIVED', 'VERIFIED')),
  updated_by     uuid REFERENCES users(id),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (opportunity_id, code),
  FOREIGN KEY (tenant_id, opportunity_id) REFERENCES opportunities (tenant_id, id)
);

-- Evidence that the transfer really happened, as confirmed by a trusted source (see TransferVerifier).
CREATE TABLE transfers (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  opportunity_id uuid NOT NULL UNIQUE,
  evidence_ref   text NOT NULL,
  source         text NOT NULL,
  verified_by    uuid NOT NULL REFERENCES users(id),
  verified_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, opportunity_id) REFERENCES opportunities (tenant_id, id)
);

-- Durable timers live in Postgres, so a restart loses nothing: the worker sweeps what is due.
CREATE TABLE deal_timers (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  opportunity_id uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('OFFER_EXPIRY')),
  ref_id         uuid NOT NULL,
  due_at         timestamptz NOT NULL,
  status         text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'DONE')),
  processed_at   timestamptz,
  UNIQUE (kind, ref_id),
  FOREIGN KEY (tenant_id, opportunity_id) REFERENCES opportunities (tenant_id, id)
);
CREATE INDEX deal_timers_due_idx ON deal_timers (due_at) WHERE status = 'PENDING';

GRANT SELECT, INSERT, UPDATE ON offers, document_items, transfers, deal_timers TO estateswarm_app;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['offers', 'document_items', 'transfers', 'deal_timers'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
  END LOOP;
END $$;
