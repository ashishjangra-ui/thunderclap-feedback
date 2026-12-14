-- Workspace-wide label list (name + colour). Threads still store label names in threads.labels.
CREATE TABLE labels (
  name       TEXT PRIMARY KEY COLLATE NOCASE,
  color      TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
INSERT INTO labels (name, color, created_at) VALUES
  ('Bug', 'pink', 0), ('Copy change', 'lime', 0), ('Design tweak', 'yellow', 0),
  ('Dev task', 'periwinkle', 0), ('Content', 'gray', 0), ('High priority', 'salmon', 0),
  ('Image change', 'cyan', 0), ('SEO', 'mint', 0);
-- Keep every label already used on a comment.
INSERT OR IGNORE INTO labels (name, color, created_at)
  SELECT DISTINCT j.value, 'gray', 0 FROM threads t, json_each(t.labels) j WHERE j.type = 'text';
