-- A journal event keeps its original path forever. Resolve its current
-- project separately, and only for events that existed at the time of a move.
-- A new project at the old path therefore gets its own history.
CREATE TABLE project_relinked_activity (
  sequence_id INTEGER PRIMARY KEY REFERENCES activity_events(sequence_id),
  project_path TEXT REFERENCES projects(path) ON UPDATE CASCADE ON DELETE SET NULL
);
CREATE INDEX project_relinked_activity_path ON project_relinked_activity(project_path, sequence_id);
