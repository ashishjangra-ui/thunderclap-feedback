-- Team members (agency side). Clients comment as guests through share links.
CREATE TABLE users (
  id          TEXT PRIMARY KEY,
  email       TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  pass_hash   TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);

-- Session id = SHA-256 of the cookie token, so a DB leak can't be replayed.
CREATE TABLE sessions (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  INTEGER NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

-- A canvas = one website under review.
CREATE TABLE canvases (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  url           TEXT NOT NULL,
  share_token   TEXT NOT NULL UNIQUE,
  share_enabled INTEGER NOT NULL DEFAULT 1,
  archived      INTEGER NOT NULL DEFAULT 0,
  created_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

-- A thread = one pin on a page, holding a conversation.
CREATE TABLE threads (
  id          TEXT PRIMARY KEY,
  canvas_id   TEXT NOT NULL REFERENCES canvases(id) ON DELETE CASCADE,
  number      INTEGER NOT NULL,
  page_path   TEXT NOT NULL,
  selector    TEXT,
  x_pct       REAL,
  y_pct       REAL,
  doc_x       REAL NOT NULL,
  doc_y       REAL NOT NULL,
  viewport_w  INTEGER,
  breakpoint  TEXT,
  status      TEXT NOT NULL DEFAULT 'open',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX idx_threads_canvas ON threads(canvas_id, page_path);

CREATE TABLE comments (
  id           TEXT PRIMARY KEY,
  thread_id    TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  user_id      TEXT REFERENCES users(id) ON DELETE SET NULL,
  author_name  TEXT NOT NULL,
  author_email TEXT,
  is_guest     INTEGER NOT NULL DEFAULT 0,
  body         TEXT NOT NULL,
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_comments_thread ON comments(thread_id);
