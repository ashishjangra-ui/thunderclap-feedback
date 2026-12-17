-- Text change suggestions: a thread can carry the original copy and the proposed copy.
ALTER TABLE threads ADD COLUMN kind TEXT NOT NULL DEFAULT 'comment';
ALTER TABLE threads ADD COLUMN original_text TEXT;
ALTER TABLE threads ADD COLUMN suggested_text TEXT;

-- "Finish review": a client marks a round of feedback as done.
CREATE TABLE review_rounds (
  id            TEXT PRIMARY KEY,
  canvas_id     TEXT NOT NULL REFERENCES canvases(id) ON DELETE CASCADE,
  guest_name    TEXT NOT NULL,
  guest_email   TEXT,
  message       TEXT,
  comment_count INTEGER NOT NULL DEFAULT 0,
  since         INTEGER NOT NULL,
  created_at    INTEGER NOT NULL,
  seen_at       INTEGER
);
CREATE INDEX idx_rounds_canvas ON review_rounds(canvas_id, created_at);

-- Password reset links. Only the SHA-256 of the token is stored.
CREATE TABLE password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER
);
CREATE INDEX idx_resets_user ON password_resets(user_id, created_at);
