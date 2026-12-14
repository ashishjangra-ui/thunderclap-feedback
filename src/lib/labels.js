import { HttpError, str, now } from './util.js';

/** Fixed palette so colours look the same everywhere (and stay readable in dark mode). */
export const LABEL_COLORS = ['blue', 'gray', 'lime', 'yellow', 'lilac', 'periwinkle', 'salmon', 'mint', 'cyan', 'peach', 'pink'];

export async function listLabels(db) {
  const { results } = await db.prepare('SELECT name, color FROM labels ORDER BY name COLLATE NOCASE').all();
  return results;
}

export function cleanLabelName(v) {
  const name = str(v, { max: 30, name: 'Label' });
  if (!name) throw new HttpError(400, 'Label name is required');
  return name;
}

/** Make sure every name has a row (new ones get grey). */
export async function ensureLabels(db, names) {
  if (!names.length) return;
  const t = now();
  await db.batch(names.map((n) => db.prepare('INSERT OR IGNORE INTO labels (name, color, created_at) VALUES (?, ?, ?)').bind(n, 'gray', t)));
}
