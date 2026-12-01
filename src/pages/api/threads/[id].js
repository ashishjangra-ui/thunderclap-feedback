import { env } from 'cloudflare:workers';
import { handler, json, readJson, now, HttpError } from '../../../lib/util.js';
import { threadAccess, requireTeam } from '../../../lib/access.js';
import { getThread } from '../../../lib/threads.js';

// PATCH /api/threads/:id — { status: "open" | "resolved" }  (team only)
export const PATCH = handler(async ({ params, request, locals }) => {
  const { thread, role } = await threadAccess(env.DB, params.id, { user: locals.user, request });
  requireTeam(role);
  const { status } = await readJson(request);
  if (status !== 'open' && status !== 'resolved') throw new HttpError(400, 'Invalid status');
  const t = now();
  await env.DB.prepare('UPDATE threads SET status = ?, resolved_at = ?, updated_at = ? WHERE id = ?')
    .bind(status, status === 'resolved' ? t : null, t, thread.id).run();
  return json({ thread: await getThread(env.DB, thread.id) });
});

export const DELETE = handler(async ({ params, request, locals }) => {
  const { thread, role } = await threadAccess(env.DB, params.id, { user: locals.user, request });
  requireTeam(role);
  await env.DB.prepare('DELETE FROM threads WHERE id = ?').bind(thread.id).run();
  return json({ ok: true });
});
