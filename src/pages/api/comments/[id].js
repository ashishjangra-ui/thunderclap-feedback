import { env } from 'cloudflare:workers';
import { handler, json, now, HttpError } from '../../../lib/util.js';
import { threadAccess, requireTeam } from '../../../lib/access.js';
import { getThread } from '../../../lib/threads.js';
import { eventStmt } from '../../../lib/activity.js';
import { purgeFiles } from '../../../lib/files.js';

// DELETE /api/comments/:id — team only. Deleting the last comment removes the thread.
export const DELETE = handler(async ({ params, request, locals }) => {
  const c = await env.DB.prepare('SELECT id, thread_id, author_name FROM comments WHERE id = ?').bind(params.id).first();
  if (!c) throw new HttpError(404, 'Comment not found');
  const { thread, role } = await threadAccess(env.DB, c.thread_id, { user: locals.user, request });
  requireTeam(role);

  await purgeFiles(env, 'comment_id = ?', [c.id]);
  await env.DB.prepare('DELETE FROM comments WHERE id = ?').bind(c.id).run();
  const left = await env.DB.prepare('SELECT COUNT(*) AS n FROM comments WHERE thread_id = ?').bind(thread.id).first();
  if (!left.n) {
    await purgeFiles(env, 'thread_id = ?', [thread.id]);
    await env.DB.prepare('DELETE FROM threads WHERE id = ?').bind(thread.id).run();
    return json({ thread: null });
  }
  const t = now();
  await env.DB.batch([
    eventStmt(env.DB, thread.id, { userId: locals.user.id, name: locals.user.name }, 'reply_deleted', t, { from: c.author_name }),
    env.DB.prepare('UPDATE threads SET updated_at = ? WHERE id = ?').bind(t, thread.id),
  ]);
  return json({ thread: await getThread(env.DB, thread.id, { userId: locals.user.id }) });
});
