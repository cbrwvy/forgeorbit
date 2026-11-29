-- FO-PROVIDERS-SIMPLIFY01: Widen harnesses.kind CHECK to allow 'custom'
-- generic/extensible CLI harnesses and add structured cli_config_json.
--
-- Follows the existing SQLite table-rebuild recipe (032/037/046/061) while
-- preserving every existing harness row, ID, enabled flag, home, bin, and env
-- verbatim.

CREATE TABLE harnesses_new (
  id              TEXT PRIMARY KEY,
  kind            TEXT NOT NULL CHECK (kind IN ('claude-code', 'codex', 'cursor', 'grok', 'gemini', 'kimi', 'fx', 'antigravity', 'custom')),
  label           TEXT NOT NULL,
  is_builtin      INTEGER NOT NULL DEFAULT 0,
  home            TEXT,
  bin             TEXT,
  env_json        TEXT NOT NULL DEFAULT '{}',
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  enabled         INTEGER NOT NULL DEFAULT 1,
  cli_config_json TEXT
);

INSERT INTO harnesses_new
  (id, kind, label, is_builtin, home, bin, env_json, created_at, updated_at, enabled, cli_config_json)
SELECT
  id, kind, label, is_builtin, home, bin, env_json, created_at, updated_at, enabled, NULL
FROM harnesses;

-- A table rebuild must not reap child rows. `account_harness_bindings`
-- references `harnesses(id)` ON DELETE CASCADE, and SQLite applies that
-- cascade to the implicit delete performed by DROP TABLE — silently erasing
-- every account's harness binding (and, through the binding's own cascade,
-- its profile associations) on upgrade. Save and restore those rows across
-- the rebuild so the harness IDs, and therefore the bindings, survive
-- verbatim. (No other table references `harnesses`.)
CREATE TABLE _account_harness_bindings_saved AS SELECT * FROM account_harness_bindings;
CREATE TABLE _account_profile_associations_saved AS SELECT * FROM account_profile_associations;

DROP TABLE harnesses;
ALTER TABLE harnesses_new RENAME TO harnesses;

INSERT OR IGNORE INTO account_harness_bindings SELECT * FROM _account_harness_bindings_saved;
INSERT OR IGNORE INTO account_profile_associations SELECT * FROM _account_profile_associations_saved;
DROP TABLE _account_harness_bindings_saved;
DROP TABLE _account_profile_associations_saved;
