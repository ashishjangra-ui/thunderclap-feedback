import { HttpError, str } from './util.js';

const visible = (user, f) => !!f && (f.team ? !!user.team : f.created_by === user.id);

/** Folders this person can see: the team's, or their own private ones. */
export async function listFolders(db, user) {
  const { results } = await db.prepare(
    `SELECT id, name, team, created_at FROM folders
     WHERE (? = 1 AND team = 1) OR (team = 0 AND created_by = ?) ORDER BY name COLLATE NOCASE`
  ).bind(user.team ? 1 : 0, user.id).all();
  return results;
}

export async function loadFolder(db, id, user) {
  const f = await db.prepare('SELECT * FROM folders WHERE id = ?').bind(String(id)).first();
  if (!visible(user, f)) throw new HttpError(404, 'Folder not found');
  return f;
}

/** Checks a folder choice for a canvas. '' or null = no folder. */
export async function folderForCanvas(db, id, user, canvasTeam) {
  if (id === null || id === undefined || id === '') return null;
  const f = await loadFolder(db, id, user);
  // A private canvas in a shared folder (or the reverse) would vanish for someone.
  if (!!f.team !== !!canvasTeam) throw new HttpError(400, "That folder can't hold this canvas");
  return f.id;
}

/** Validated folder name; two folders with the same name would be impossible to tell apart. */
export async function folderName(db, raw, user, exceptId = '') {
  const name = str(raw, { required: true, max: 80, name: 'Folder name' });
  const taken = (await listFolders(db, user)).some((f) => f.id !== exceptId && f.name.toLowerCase() === name.toLowerCase());
  if (taken) throw new HttpError(409, 'There is already a folder with that name');
  return name;
}
