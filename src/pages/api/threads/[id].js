import { env } from 'cloudflare:workers';
import { handler, json, readJson, now, HttpError } from '../../../lib/util.js';
import { threadAccess, requireTeam } from '../../../lib/access.js';
import { getThread, workflowFields, updateClause } from '../../../lib/threads.js';
import { changeStmts } from '../../../lib/activity.js';
import { purgeFiles } from '../../../lib/files.js';

// PATCH /api/threads/:id — any of { status, priority, assignee_id, visibility, labels } (team only)
export const PATCH = handler(async ({ params, request, locals }) => {
  const { thread, role, canvas } = await threadAccess(env.DB, params.id, { user: locals.user, request });
  requireTeam(role);
  const fields = await workflowFields(env.DB, await readJson(request), canvas);
  if (!Object.keys(fields).length) throw new HttpError(400, 'Nothing to update');
  const t = now();
  const { sql, vals } = updateClause(fields, t);
  await env.DB.batch([
    ...changeStmts(env.DB, fields, locals.user, t, 'id = ?', [thread.id]),
    env.DB.prepare(`UPDATE threads SET ${sql} WHERE id = ?`).bind(...vals, thread.id),
  ]);
  return json({ thread: await getThread(env.DB, thread.id, { userId: locals.user.id }) });
});

export const DELETE = handler(async ({ params, request, locals }) => {
  const { thread, role, canvas } = await threadAccess(env.DB, params.id, { user: locals.user, request });
  requireTeam(role);
  await purgeFiles(env, 'thread_id = ?', [thread.id]);
  await env.DB.prepare('DELETE FROM threads WHERE id = ?').bind(thread.id).run();
  return json({ ok: true });
});
