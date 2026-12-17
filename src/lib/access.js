import { HttpError, safeEqual } from './util.js';

/**
 * Can this signed-in person manage the canvas? Team members (team_members) share every
 * team canvas; anyone else only sees the canvases they made themselves.
 */
export function ownsCanvas(user, canvas) {
  return !!user && ((user.team && canvas.team) || canvas.created_by === user.id);
}

/** SQL filter + binds for "canvases this user can see" (alias c). */
export function canvasScope(user) {
  return { sql: '((? = 1 AND c.team = 1) OR c.created_by = ?)', binds: [user.team ? 1 : 0, user.id] };
}

/**
 * Who may touch a canvas:
 *  - "team":  its owner, or any team member for a team canvas (full controls)
 *  - "guest": anyone holding the canvas share token (sent as the x-share-token header)
 */
export async function canvasAccess(db, canvasId, { user, request, token: tokenParam }) {
  const canvas = await db.prepare('SELECT * FROM canvases WHERE id = ?').bind(canvasId).first();
  if (!canvas) throw new HttpError(404, 'Canvas not found');
  if (ownsCanvas(user, canvas)) return { canvas, role: 'team' };
  // <img> tags can't send headers, so file URLs may carry the share token as ?s=.
  const token = request.headers.get('x-share-token') || tokenParam;
  if (token && canvas.share_enabled && !canvas.archived && safeEqual(token, canvas.share_token)) {
    return { canvas, role: 'guest' };
  }
  // Signed in but not theirs: behave as if it doesn't exist.
  if (user) throw new HttpError(404, 'Canvas not found');
  throw new HttpError(401, 'Not allowed');
}

export async function threadAccess(db, threadId, ctx) {
  const thread = await db.prepare('SELECT * FROM threads WHERE id = ?').bind(threadId).first();
  if (!thread) throw new HttpError(404, 'Thread not found');
  const access = await canvasAccess(db, thread.canvas_id, ctx);
  // Private threads are team-only: to a client they simply don't exist.
  if (access.role === 'guest' && thread.visibility === 'private') throw new HttpError(404, 'Thread not found');
  return { ...access, thread };
}

export function requireTeam(role) {
  if (role !== 'team') throw new HttpError(403, 'Only the team can do that');
}

/** Options for listThreads/getThread from the caller's role. */
export function viewer(role, user) {
  return { userId: role === 'team' ? user.id : null, guest: role !== 'team' };
}

export function requireUser(user) {
  if (!user) throw new HttpError(401, 'Please log in');
}
