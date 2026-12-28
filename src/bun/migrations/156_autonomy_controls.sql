-- Stop receipts outlive the active host, including the interval between process exit and QC settlement.
CREATE TABLE IF NOT EXISTS autonomy_run_stops (
  run_id TEXT PRIMARY KEY,
  mission_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  settled_at INTEGER
);

-- A single logical launch can consume capacity in several intersecting grants.
-- Keep the original reservation and owner binding intact for recovery and audit.
CREATE TABLE IF NOT EXISTS autonomy_action_coverage (
  reservation_id TEXT NOT NULL REFERENCES autonomy_action_reservations(id) ON DELETE CASCADE,
  activation_id TEXT NOT NULL REFERENCES autonomy_activations(id) ON DELETE CASCADE,
  PRIMARY KEY (reservation_id, activation_id)
);
CREATE INDEX IF NOT EXISTS idx_autonomy_action_coverage_activation ON autonomy_action_coverage (activation_id);

INSERT OR IGNORE INTO autonomy_action_coverage (reservation_id, activation_id)
SELECT r.id, a.id FROM autonomy_action_reservations r
JOIN autonomy_activations a ON a.id = r.activation_id;

-- Backfill earlier overlapping grants against the original admission time and
-- explicit project/task scope. A later, independent policy starts its own ledger.
INSERT OR IGNORE INTO autonomy_action_coverage (reservation_id, activation_id)
SELECT r.id, a.id FROM autonomy_activations a
JOIN autonomy_policies p ON p.id = a.policy_id AND p.revision = a.revision
JOIN autonomy_action_reservations r ON r.action IN ('launch_task', 'run_qc')
  AND a.activated_at <= r.created_at AND a.expires_at > r.created_at
WHERE a.status IN ('active', 'paused')
  AND r.project_path IN (SELECT value FROM json_each(p.body_json, '$.projects'))
  AND (json_extract(p.body_json, '$.scopeKind') != 'task'
    OR r.task_id IN (SELECT value FROM json_each(p.body_json, '$.taskIds')));

-- Only an actual newer activation supersedes an older grant. A draft never does.
-- Record each legacy reconciliation once, including when the latest grant is closed.
INSERT OR IGNORE INTO autonomy_recovery_journal (id, kind, payload_json, created_at)
SELECT 'superseded:' || a.id, 'policy_superseded',
  json_object('policyId', a.policy_id, 'activationId', a.id, 'revision', a.revision), unixepoch() * 1000
FROM autonomy_activations a WHERE a.status IN ('active', 'paused') AND EXISTS (
  SELECT 1 FROM autonomy_activations newer WHERE newer.policy_id = a.policy_id AND newer.revision > a.revision
);
UPDATE autonomy_activations SET status = 'revoked', updated_at = unixepoch() * 1000
WHERE status IN ('active', 'paused') AND EXISTS (
  SELECT 1 FROM autonomy_activations newer
  WHERE newer.policy_id = autonomy_activations.policy_id AND newer.revision > autonomy_activations.revision
);
UPDATE autonomy_policies SET status = 'revoked', updated_at = unixepoch() * 1000
WHERE status IN ('active', 'paused') AND EXISTS (
  SELECT 1 FROM autonomy_activations a WHERE a.policy_id = autonomy_policies.id
    AND a.revision = autonomy_policies.revision AND a.status = 'revoked'
);
UPDATE autonomy_action_reservations SET status = 'cancelled', updated_at = unixepoch() * 1000
WHERE status = 'reserved' AND id IN (
  SELECT c.reservation_id FROM autonomy_action_coverage c
  JOIN autonomy_activations a ON a.id = c.activation_id WHERE a.status IN ('revoked', 'expired')
);

-- Preserve actual spend through a revision change, including admissions originally
-- bound to a different policy. The primary key deduplicates shared coverage.
INSERT OR IGNORE INTO autonomy_action_coverage (reservation_id, activation_id)
SELECT c.reservation_id, newer.id FROM autonomy_action_coverage c
JOIN autonomy_action_reservations r ON r.id = c.reservation_id
JOIN autonomy_activations old ON old.id = c.activation_id
JOIN autonomy_activations newer ON newer.policy_id = old.policy_id AND newer.revision > old.revision
WHERE r.status IN ('consumed', 'released') AND r.action IN ('launch_task', 'run_qc');

-- Legacy non-objective reviews often kept a consumed QC claim after the run
-- settled. Counting it as a live worker now would strand that grant forever.
UPDATE autonomy_action_reservations AS r SET status = 'released', updated_at = unixepoch() * 1000
WHERE r.status = 'consumed' AND r.action IN ('run_qc', 'launch_task')
  AND EXISTS (SELECT 1 FROM orchestration_missions m WHERE m.id = r.mission_id
    AND (r.action = 'run_qc' OR m.status IN ('completed', 'cancelled', 'failed')))
  AND NOT EXISTS (SELECT 1 FROM orchestration_reservations s WHERE s.task_id = r.task_id
    AND s.mission_id = r.mission_id AND s.status IN ('reserved', 'starting', 'running', 'awaiting_qc', 'qc_running'))
  AND NOT EXISTS (SELECT 1 FROM runs t LEFT JOIN run_terminations x ON t.id = x.run_id WHERE t.task_id = r.task_id
    AND (t.status = 'running' OR x.outcome IN ('unconfirmed', 'recovered-alive', 'recovered-unknown')))
  AND NOT EXISTS (SELECT 1 FROM task_quality_reviews q WHERE q.task_id = r.task_id AND q.status = 'running');
