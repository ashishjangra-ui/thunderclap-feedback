-- Invite list for the team side of the tool. Only these emails can sign up, log in,
-- or use any app page or API. Clients don't need to be here: they use share links.
CREATE TABLE team_members (
  email      TEXT PRIMARY KEY COLLATE NOCASE,
  created_at INTEGER NOT NULL
);
-- Start with everyone who has an account today.
INSERT INTO team_members (email, created_at) SELECT lower(email), 1797552000000 FROM users;
