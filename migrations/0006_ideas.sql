-- Ideas board: the team suggests features for the tool and votes on them.
CREATE TABLE ideas (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  details     TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'new',  -- new | planned | in_progress | shipped | declined
  created_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX idx_ideas_status ON ideas(status);

-- One vote per person per idea.
CREATE TABLE idea_votes (
  idea_id    TEXT NOT NULL REFERENCES ideas(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (idea_id, user_id)
);
CREATE INDEX idx_idea_votes_user ON idea_votes(user_id);

-- Who may see the ideas board and vote (signed-in team members whose email is listed here).
CREATE TABLE idea_members (
  email      TEXT PRIMARY KEY COLLATE NOCASE,
  created_at INTEGER NOT NULL
);
-- Start with everyone who has an account today; more are added later.
INSERT INTO idea_members (email, created_at) SELECT lower(email), 1797465600000 FROM users;

-- Start with the backlog from the old suggestions sheet.
INSERT INTO ideas (id, title, details, status, created_at, updated_at) VALUES
  ('seed-text-change', 'Text change suggestions', 'Select text on the page and suggest new copy, shown as before and after, so writers do not retype the original.', 'shipped', 1797465600000, 1797465600000),
  ('seed-email-notify', 'Email notifications', 'Email the team when a client comments or replies, and email the client when their comment is resolved.', 'planned', 1797465600001, 1797465600001),
  ('seed-password-reset', 'Password reset', 'Let people reset a forgotten password by email instead of asking an admin.', 'shipped', 1797465600002, 1797465600002),
  ('seed-custom-domain', 'Custom domain', 'Move the tool from the workers.dev address to our own domain.', 'planned', 1797465600003, 1797465600003),
  ('seed-mentions', '@mention autocomplete', 'Typing @ in a comment lists team members, and the person mentioned is notified.', 'shipped', 1797465600004, 1797465600004),
  ('seed-activity-feed', 'Activity feed', 'One list of the latest comments and replies across all canvases.', 'new', 1797465600005, 1797465600005),
  ('seed-finish-review', 'Finish review button for clients', 'Clients mark their review round as done, and the team gets one summary instead of a stream of comments.', 'shipped', 1797465600006, 1797465600006),
  ('seed-login-limit', 'Limit repeated failed logins', 'Slow down sign-in after several wrong passwords to block guessing.', 'planned', 1797465600007, 1797465600007);
