import { env } from 'cloudflare:workers';
import { handler, json, readJson, str, randomId, now, normalizeSiteUrl } from '../../../lib/util.js';
import { canvasAccess, requireTeam } from '../../../lib/access.js';
import { folderForCanvas } from '../../../lib/folders.js';

// PATCH /api/canvases/:id — { name?, url?, archived?, folder_id?, share_enabled?, regenerate_share? }
export const PATCH = handler(async ({ params, request, locals }) => {
  const { canvas, role } = await canvasAccess(env.DB, params.id, { user: locals.user, request });
  requireTeam(role);
  const body = await readJson(request);

  const next = {
    name: body.name !== undefined ? str(body.name, { required: true, max: 120, name: 'Name' }) : canvas.name,
    url: body.url !== undefined ? normalizeSiteUrl(body.url) : canvas.url,
    archived: body.archived !== undefined ? (body.archived ? 1 : 0) : canvas.archived,
    share_enabled: body.share_enabled !== undefined ? (body.share_enabled ? 1 : 0) : canvas.share_enabled,
    folder_id: body.folder_id !== undefined ? await folderForCanvas(env.DB, body.folder_id, locals.user, canvas.team) : canvas.folder_id,
    share_token: body.regenerate_share ? randomId(24) : canvas.share_token,
  };

  await env.DB.prepare(
    'UPDATE canvases SET name = ?, url = ?, archived = ?, folder_id = ?, share_enabled = ?, share_token = ?, updated_at = ? WHERE id = ?'
  ).bind(next.name, next.url, next.archived, next.folder_id, next.share_enabled, next.share_token, now(), canvas.id).run();

  return json({ canvas: { ...canvas, ...next } });
});

export const DELETE = handler(async ({ params, request, locals }) => {
  const { canvas, role } = await canvasAccess(env.DB, params.id, { user: locals.user, request });
  requireTeam(role);
  await env.DB.prepare('DELETE FROM canvases WHERE id = ?').bind(canvas.id).run();
  return json({ ok: true });
});
