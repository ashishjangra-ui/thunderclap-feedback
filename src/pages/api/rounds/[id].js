import { env } from 'cloudflare:workers';
import { handler, json, now, HttpError } from '../../../lib/util.js';
import { ownsCanvas } from '../../../lib/access.js';

// PATCH /api/rounds/:id — { seen: true|false } (team only).
export const PATCH = handler(async ({ params, request, locals }) => {
  if (!locals.user) throw new HttpError(401, 'Sign in required');
  const b = await request.json().catch(() => ({}));
  const canvas = await env.DB.prepare(
    'SELECT c.* FROM review_rounds r JOIN canvases c ON c.id = r.canvas_id WHERE r.id = ?'
  ).bind(params.id).first();
  if (!canvas || !ownsCanvas(locals.user, canvas)) throw new HttpError(404, 'Review not found');
  await env.DB.prepare('UPDATE review_rounds SET seen_at = ? WHERE id = ?')
    .bind(b.seen === false ? null : now(), params.id).run();
  return json({ ok: true });
});
