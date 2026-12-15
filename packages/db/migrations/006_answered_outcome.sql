-- 006: a turn can be answered without a search (mortgage question, market question), so it needs its own outcome.
ALTER TABLE workflow_runs DROP CONSTRAINT workflow_runs_outcome_check;
ALTER TABLE workflow_runs ADD CONSTRAINT workflow_runs_outcome_check
  CHECK (outcome IN ('SHORTLIST', 'NO_MATCHES', 'SEARCH_FAILED', 'NEED_DETAILS', 'NOT_SUPPORTED', 'ANSWERED'));
