import { env } from 'cloudflare:workers';
import { handler, json, readJson, randomId, now } from '../../../lib/util.js';
import { requireUser } from '../../../lib/access.js';
import { folderName } from '../../../lib/folders.js';

// POST /api/folders — { name }. (Folders are listed by GET /api/canvases.)
export const POST = handler(async ({ request, locals }) => {
  requireUser(locals.user);
  const name = await folderName(env.DB, (await readJson(request)).name, locals.user);
  const folder = { id: randomId(), name, team: locals.user.team ? 1 : 0, created_at: now() };
  await env.DB.prepare('INSERT INTO folders (id, name, team, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(folder.id, name, folder.team, locals.user.id, folder.created_at).run();
  return json({ folder }, 201);
});
