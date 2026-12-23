-- Project folders. A canvas sits in at most one folder; deleting a folder keeps its canvases.
-- Same split as canvases: team = 1 is shared by the team, team = 0 belongs to created_by.
CREATE TABLE folders (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  team        INTEGER NOT NULL DEFAULT 1,
  created_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL
);
ALTER TABLE canvases ADD COLUMN folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL;
CREATE INDEX idx_canvases_folder ON canvases(folder_id);

-- Comment priority: 'high', 'medium', 'low', or NULL (not set). Set by the team, visible to clients.
ALTER TABLE threads ADD COLUMN priority TEXT;

-- "Comment left on" details (shown to the team only). NULL for comments made before this.
ALTER TABLE threads ADD COLUMN page_title TEXT;
ALTER TABLE threads ADD COLUMN browser TEXT;
ALTER TABLE threads ADD COLUMN os TEXT;
ALTER TABLE threads ADD COLUMN viewport_h INTEGER;

-- Where the comment points inside its screenshot, as JSON fractions {x,y,w,h,px,py}; drives the zoomed preview.
ALTER TABLE threads ADD COLUMN focus TEXT;
