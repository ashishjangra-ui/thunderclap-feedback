-- Files live in R2 (binding FILES); this table is the index + access-control link.
-- kind: 'screenshot' (auto capture of the pinned area, one per thread) or 'file' (user attachment).
CREATE TABLE attachments (
  id          TEXT PRIMARY KEY,
  thread_id   TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  comment_id  TEXT REFERENCES comments(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,
  r2_key      TEXT NOT NULL,
  name        TEXT,
  mime        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  width       INTEGER,
  height      INTEGER,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_attachments_thread ON attachments(thread_id);
CREATE INDEX idx_attachments_comment ON attachments(comment_id);
