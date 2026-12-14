import { env } from 'cloudflare:workers';
import { handler, json, HttpError } from '../../../lib/util.js';
import { threadAccess, requireTeam, viewer } from '../../../lib/access.js';
import { getThread } from '../../../lib/threads.js';
import { IMAGE_TYPES, purgeFiles } from '../../../lib/files.js';

async function load(id) {
  const f = await env.DB.prepare('SELECT * FROM attachments WHERE id = ?').bind(id).first();
  if (!f) throw new HttpError(404, 'File not found');
  return f;
}

/**
 * GET /api/files/:id — stream a file from R2 (team, or guests with the share token as
 * x-share-token or ?s=). Private threads stay invisible to guests (threadAccess → 404).
 */
export const GET = handler(async ({ params, request, locals, url }) => {
  if (!env.FILES) throw new HttpError(404, 'File not found');
  const f = await load(params.id);
  await threadAccess(env.DB, f.thread_id, { user: locals.user, request, token: url.searchParams.get('s') });
  const obj = await env.FILES.get(f.r2_key);
  if (!obj) throw new HttpError(404, 'File not found');
  const safeName = (f.name || 'file').replace(/["\\\r\n]/g, '_');
  return new Response(obj.body, {
    headers: {
      'content-type': f.mime,
      'content-length': String(f.size),
      'cache-control': 'private, max-age=600',
      'content-disposition': `${IMAGE_TYPES.has(f.mime) || f.mime === 'application/pdf' ? 'inline' : 'attachment'}; filename="${safeName}"`,
      'x-content-type-options': 'nosniff',
      // Even if something slipped through, it can't run scripts on the app origin.
      'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; plugin-types application/pdf; sandbox",
    },
  });
});

/** DELETE /api/files/:id — remove one attachment (team only). */
export const DELETE = handler(async ({ params, request, locals }) => {
  const f = await load(params.id);
  const { role } = await threadAccess(env.DB, f.thread_id, { user: locals.user, request });
  requireTeam(role);
  await purgeFiles(env, 'id = ?', [f.id]);
  await env.DB.prepare('DELETE FROM attachments WHERE id = ?').bind(f.id).run();
  return json({ thread: await getThread(env.DB, f.thread_id, viewer(role, locals.user)) });
});
