-- The application decision commits before publication to the separate Brain
-- index. Keep a durable link so an interrupted publication can resume once.
CREATE TABLE brain_approval_publications (
  candidate_id TEXT PRIMARY KEY REFERENCES brain_extraction_candidates(id) ON DELETE CASCADE,
  memory_id TEXT NOT NULL UNIQUE,
  decided_at INTEGER NOT NULL,
  published_at INTEGER
);
CREATE INDEX brain_publications_pending ON brain_approval_publications(candidate_id)
  WHERE published_at IS NULL;

-- Older overlapping decisions could leave a rejection reason on an approval.
-- Keep the original evidence separate from the effective decision.
ALTER TABLE brain_extraction_candidates ADD COLUMN superseded_decision_reason TEXT;
UPDATE brain_extraction_candidates
SET superseded_decision_reason = decision_reason, decision_reason = NULL
WHERE status = 'approved' AND decision_reason IS NOT NULL;
