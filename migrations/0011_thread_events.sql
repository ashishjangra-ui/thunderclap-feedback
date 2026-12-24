-- Activity log: who changed what on a comment, and when.
-- Names and values are stored as they were at the time, so the log still reads right after renames.
CREATE TABLE thread_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id  TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  user_id    TEXT REFERENCES users(id) ON DELETE SET NULL,
  actor_name TEXT NOT NULL,
  is_guest   INTEGER NOT NULL DEFAULT 0,
  type       TEXT NOT NULL, -- created | status | priority | assignee | visibility | label_add | label_remove | reply_deleted
  from_val   TEXT,
  to_val     TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_thread_events_thread ON thread_events(thread_id, id);

-- Existing comments start their log with who created them (earlier changes were never recorded).
INSERT INTO thread_events (thread_id, user_id, actor_name, is_guest, type, created_at)
SELECT t.id, c.user_id, c.author_name, c.is_guest, 'created', t.created_at
FROM threads t JOIN comments c ON c.id = (SELECT id FROM comments WHERE thread_id = t.id ORDER BY created_at, rowid LIMIT 1)
ORDER BY t.created_at;
