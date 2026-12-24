-- When the author last edited their comment (NULL = never edited).
ALTER TABLE comments ADD COLUMN edited_at INTEGER;
