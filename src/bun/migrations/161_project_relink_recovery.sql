-- One unfinished project move can exist per profile. Keep its exact Brain
-- membership until the separate index and all revision files follow it.
CREATE TABLE project_relink_recovery (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  old_path TEXT NOT NULL,
  new_path TEXT NOT NULL REFERENCES projects(path) ON UPDATE RESTRICT ON DELETE RESTRICT,
  memory_ids TEXT NOT NULL CHECK (json_array_length(memory_ids) > 0),
  CHECK (old_path <> new_path)
);
