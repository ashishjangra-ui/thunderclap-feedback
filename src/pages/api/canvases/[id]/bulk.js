import { env } from 'cloudflare:workers';
import { handler, json, readJson, now, HttpError } from '../../../../lib/util.js';
import { canvasAccess, requireTeam } from '../../../../lib/access.js';
import { listThreads, workflowFields, updateClause } from '../../../../lib/threads.js';
import { changeStmts } from '../../../../lib/activity.js';
import { purgeFiles } from '../../../../lib/files.js';

const MAX = 2000;

/**
 * POST /api/canvases/:id/bulk — act on many threads at once (team only).
 * { ids: [...], status?, priority?, assignee_id?, visibility?, labels?, read?: true|false, delete?: true }
 * Ids are passed as one JSON parameter (json_each) so D1's bound-parameter limit never bites,
 * and every statement is scoped to this canvas so foreign ids are ignored.
 */
export const POST = handler(async ({ params, request, locals }) => {
  const { canvas, role } = await canvasAccess(env.DB, params.id, { user: locals.user, request });
  requireTeam(role);
  const b = await readJson(request, 256 * 1024);
  const ids = Array.isArray(b.ids) ? [...new Set(b.ids.filter((x) => typeof x === 'string'))] : [];
  if (!ids.length) throw new HttpError(400, 'Select at least one comment');
  if (ids.length > MAX) throw new HttpError(400, `At most ${MAX} comments at a time`);
  const idList = JSON.stringify(ids);
  const scope = `canvas_id = ? AND id IN (SELECT value FROM json_each(?))`;
  const t = now();
  const stmts = [];

  if (b.delete === true) {
    await purgeFiles(env, `thread_id IN (SELECT id FROM threads WHERE ${scope})`, [canvas.id, idList]);
    stmts.push(env.DB.prepare(`DELETE FROM threads WHERE ${scope}`).bind(canvas.id, idList));
  } else {
    const fields = await workflowFields(env.DB, b, canvas);
    if (Object.keys(fields).length) {
      const { sql, vals } = updateClause(fields, t);
      stmts.push(...changeStmts(env.DB, fields, locals.user, t, scope, [canvas.id, idList]));
      stmts.push(env.DB.prepare(`UPDATE threads SET ${sql} WHERE ${scope}`).bind(...vals, canvas.id, idList));
    }
    if (b.read === true) {
      stmts.push(env.DB.prepare(
        `INSERT OR REPLACE INTO thread_reads (user_id, thread_id, read_at)
         SELECT ?, id, ? FROM threads WHERE ${scope}`
      ).bind(locals.user.id, t, canvas.id, idList));
    } else if (b.read === false) {
      stmts.push(env.DB.prepare(
        `DELETE FROM thread_reads WHERE user_id = ? AND thread_id IN (SELECT id FROM threads WHERE ${scope})`
      ).bind(locals.user.id, canvas.id, idList));
    }
  }
  if (!stmts.length) throw new HttpError(400, 'Choose what to change');
  await env.DB.batch(stmts);
  return json({ threads: await listThreads(env.DB, canvas.id, { userId: locals.user.id }) });
});
