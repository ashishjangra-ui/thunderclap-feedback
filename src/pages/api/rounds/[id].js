import { env } from 'cloudflare:workers';
import { handler, json, now, HttpError } from '../../../lib/util.js';

// PATCH /api/rounds/:id — { seen: true|false } (team only).
export const PATCH = handler(async ({ params, request, locals }) => {
  if (!locals.user) throw new HttpError(401, 'Sign in required');
  const b = await request.json().catch(() => ({}));
  const res = await env.DB.prepare('UPDATE review_rounds SET seen_at = ? WHERE id = ?')
    .bind(b.seen === false ? null : now(), params.id).run();
  if (!res.meta.changes) throw new HttpError(404, 'Review not found');
  return json({ ok: true });
});
