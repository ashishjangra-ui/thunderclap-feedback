-- Review workflow: four statuses, assignees, private/public visibility, labels, read state.
-- Statuses: open (shown as "Active"), in_progress, in_review, resolved. Existing rows keep their value.
ALTER TABLE threads ADD COLUMN assignee_id TEXT REFERENCES users(id) ON DELETE SET NULL;
-- private = team only (clients on the share link never see it).
ALTER TABLE threads ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public';
-- JSON array of short strings, e.g. ["Copy","Bug"].
ALTER TABLE threads ADD COLUMN labels TEXT NOT NULL DEFAULT '[]';
CREATE INDEX idx_threads_status ON threads(canvas_id, status);

-- Per team member: when they last read a thread. Unread = never read, or updated since.
CREATE TABLE thread_reads (
  user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  read_at   INTEGER NOT NULL,
  PRIMARY KEY (user_id, thread_id)
);
