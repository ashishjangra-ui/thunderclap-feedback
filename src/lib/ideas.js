import { HttpError } from './util.js';

/** True if this signed-in user is on the ideas board member list. */
export async function isIdeaMember(db, user) {
  if (!user) return false;
  return !!(await db.prepare('SELECT 1 FROM idea_members WHERE email = ?').bind(String(user.email).toLowerCase()).first());
}

/** Throws 401 when signed out, 403 when not on the member list. */
export async function requireIdeaMember(db, user) {
  if (!user) throw new HttpError(401, 'Sign in required');
  if (!(await isIdeaMember(db, user))) throw new HttpError(403, "You're not on the ideas board yet. Ask the person who runs the tool to add you.");
}

export const IDEA_STATUSES = ['new', 'planned', 'in_progress', 'shipped', 'declined'];
export const IDEA_PRIORITIES = ['must', 'should', 'nice'];

/** '' or null clears the priority; anything else must be a known value. */
export function cleanPriority(v) {
  if (v === null || v === '') return null;
  if (!IDEA_PRIORITIES.includes(v)) throw new HttpError(400, 'Unknown priority');
  return v;
}

/** Every idea with its voters, newest first (the page sorts by votes itself). */
export async function listIdeas(db, { id = null } = {}) {
  const where = id ? 'WHERE i.id = ?' : '';
  const binds = id ? [id] : [];
  const [ideas, votes] = await db.batch([
    db.prepare(
      `SELECT i.id, i.title, i.details, i.status, i.priority, i.created_by, i.created_at, i.updated_at, u.name AS author_name
       FROM ideas i LEFT JOIN users u ON u.id = i.created_by ${where} ORDER BY i.created_at DESC`
    ).bind(...binds),
    db.prepare(
      `SELECT v.idea_id, v.user_id, u.name FROM idea_votes v JOIN users u ON u.id = v.user_id
       ${id ? 'WHERE v.idea_id = ?' : ''} ORDER BY v.created_at ASC`
    ).bind(...binds),
  ]);
  const byIdea = new Map();
  for (const v of votes.results) {
    if (!byIdea.has(v.idea_id)) byIdea.set(v.idea_id, []);
    byIdea.get(v.idea_id).push({ id: v.user_id, name: v.name });
  }
  return ideas.results.map((i) => ({ ...i, voters: byIdea.get(i.id) || [] }));
}
