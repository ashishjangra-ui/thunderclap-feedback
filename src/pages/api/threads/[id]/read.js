import { env } from 'cloudflare:workers';
import { handler, json, now } from '../../../../lib/util.js';
import { threadAccess } from '../../../../lib/access.js';

// POST /api/threads/:id/read — mark a thread read for the signed-in team member.
// Guests have no read state, so this is a harmless no-op for them.
export const POST = handler(async ({ params, request, locals }) => {
  const { thread, role } = await threadAccess(env.DB, params.id, { user: locals.user, request });
  if (role !== 'team') return json({ ok: true });
  const t = now();
  await env.DB.prepare('INSERT OR REPLACE INTO thread_reads (user_id, thread_id, read_at) VALUES (?, ?, ?)')
    .bind(locals.user.id, thread.id, t).run();
  return json({ ok: true, read_at: t });
});
