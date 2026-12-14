import { HttpError, safeEqual } from './util.js';

/**
 * Who may touch a canvas:
 *  - "team":  any signed-in team member (one shared agency workspace)
 *  - "guest": anyone holding the canvas share token (sent as the x-share-token header)
 */
export async function canvasAccess(db, canvasId, { user, request, token: tokenParam }) {
  const canvas = await db.prepare('SELECT * FROM canvases WHERE id = ?').bind(canvasId).first();
  if (!canvas) throw new HttpError(404, 'Canvas not found');
  if (user) return { canvas, role: 'team' };
  // <img> tags can't send headers, so file URLs may carry the share token as ?s=.
  const token = request.headers.get('x-share-token') || tokenParam;
  if (token && canvas.share_enabled && !canvas.archived && safeEqual(token, canvas.share_token)) {
    return { canvas, role: 'guest' };
  }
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
