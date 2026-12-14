import { env } from 'cloudflare:workers';
import { handler, json, readJson, str, randomId, now } from '../../../../lib/util.js';
import { threadAccess, viewer } from '../../../../lib/access.js';
import { getThread } from '../../../../lib/threads.js';

// POST /api/threads/:id/comments — reply to a thread (team or share-link guest).
export const POST = handler(async ({ params, request, locals }) => {
  const { thread, role } = await threadAccess(env.DB, params.id, { user: locals.user, request });
  const b = await readJson(request);
  const text = str(b.body, { required: true, max: 5000, name: 'Comment' });
  const author = role === 'team'
    ? [locals.user.id, locals.user.name, locals.user.email, 0]
    : [null, str(b.author_name, { required: true, max: 80, name: 'Your name' }), str(b.author_email, { max: 200 }) || null, 1];
  const t = now();
  const commentId = randomId();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO comments (id, thread_id, user_id, author_name, author_email, is_guest, body, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(commentId, thread.id, ...author, text, t),
    env.DB.prepare('UPDATE threads SET updated_at = ? WHERE id = ?').bind(t, thread.id),
    ...(role === 'team'
      ? [env.DB.prepare('INSERT OR REPLACE INTO thread_reads (user_id, thread_id, read_at) VALUES (?, ?, ?)').bind(locals.user.id, thread.id, t)]
      : []),
  ]);
  return json({ comment_id: commentId, thread: await getThread(env.DB, thread.id, viewer(role, locals.user)) }, 201);
});
