-- A legacy PASS has no proof of the staged bytes. Never backfill it from today's files.
ALTER TABLE task_quality_reviews ADD COLUMN staged_fingerprint TEXT;
ALTER TABLE task_quality_reviews ADD COLUMN staged_test_request_id TEXT;
