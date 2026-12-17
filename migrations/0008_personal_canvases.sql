-- Team canvases (made by someone on team_members) are shared with the whole team.
-- Personal canvases (made by anyone else) are only visible to the person who made them.
-- Everything that exists today was made by the team.
ALTER TABLE canvases ADD COLUMN team INTEGER NOT NULL DEFAULT 1;
CREATE INDEX idx_canvases_owner ON canvases(created_by);
