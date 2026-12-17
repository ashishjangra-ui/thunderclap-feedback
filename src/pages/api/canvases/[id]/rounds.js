import { env } from 'cloudflare:workers';
import { handler, json } from '../../../../lib/util.js';
import { canvasAccess, requireTeam } from '../../../../lib/access.js';

// GET /api/canvases/:id/rounds — finished client reviews with the comments in each (team only).
export const GET = handler(async ({ params, request, locals }) => {
  const { canvas, role } = await canvasAccess(env.DB, params.id, { user: locals.user, request });
  requireTeam(role);
  const { results: rounds } = await env.DB.prepare(
    'SELECT * FROM review_rounds WHERE canvas_id = ? ORDER BY created_at DESC LIMIT 30'
  ).bind(canvas.id).all();
  const stmts = rounds.map((r) => env.DB.prepare(
    `SELECT c.id, c.body, c.created_at, t.id AS thread_id, t.number, t.page_path, t.status, t.kind, t.original_text, t.suggested_text
     FROM comments c JOIN threads t ON t.id = c.thread_id
     WHERE t.canvas_id = ? AND c.is_guest = 1 AND c.author_name = ? COLLATE NOCASE AND c.created_at > ? AND c.created_at <= ?
     ORDER BY c.created_at ASC LIMIT 200`
  ).bind(canvas.id, r.guest_name, r.since, r.created_at));
  const lists = stmts.length ? await env.DB.batch(stmts) : [];
  return json({ rounds: rounds.map((r, i) => ({ ...r, comments: lists[i].results })) });
});
