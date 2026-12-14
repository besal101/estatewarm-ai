-- 004: progress events per run, streamed to the browser over SSE.
-- `sequence` counts 1, 2, 3... per run. A reconnecting client sends the last sequence it saw
-- (the Last-Event-ID header) and receives only newer events, so nothing is shown twice.

CREATE TABLE run_events (
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  run_id     uuid NOT NULL,
  sequence   integer NOT NULL,
  type       text NOT NULL,
  payload    jsonb NOT NULL DEFAULT '{}', -- sanitized: agent names, statuses, counts. No PII, no tool payloads.
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, sequence),
  FOREIGN KEY (tenant_id, run_id) REFERENCES workflow_runs (tenant_id, id)
);

GRANT SELECT, INSERT ON run_events TO estateswarm_app;
ALTER TABLE run_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON run_events
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
