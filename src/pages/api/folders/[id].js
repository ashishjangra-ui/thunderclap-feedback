import { env } from 'cloudflare:workers';
import { handler, json, readJson } from '../../../lib/util.js';
import { requireUser } from '../../../lib/access.js';
import { loadFolder, folderName } from '../../../lib/folders.js';

// PATCH /api/folders/:id — { name }
export const PATCH = handler(async ({ params, request, locals }) => {
  requireUser(locals.user);
  const f = await loadFolder(env.DB, params.id, locals.user);
  const name = await folderName(env.DB, (await readJson(request)).name, locals.user, f.id);
  await env.DB.prepare('UPDATE folders SET name = ? WHERE id = ?').bind(name, f.id).run();
  return json({ folder: { id: f.id, name, team: f.team, created_at: f.created_at } });
});

// DELETE /api/folders/:id — canvases inside are kept and move out of the folder.
export const DELETE = handler(async ({ params, locals }) => {
  requireUser(locals.user);
  const f = await loadFolder(env.DB, params.id, locals.user);
  await env.DB.batch([
    env.DB.prepare('UPDATE canvases SET folder_id = NULL WHERE folder_id = ?').bind(f.id),
    env.DB.prepare('DELETE FROM folders WHERE id = ?').bind(f.id),
  ]);
  return json({ ok: true });
});
