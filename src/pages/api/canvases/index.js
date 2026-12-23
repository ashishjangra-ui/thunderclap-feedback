import { env } from 'cloudflare:workers';
import { handler, json, readJson, str, randomId, now, normalizeSiteUrl } from '../../../lib/util.js';
import { requireUser, canvasScope } from '../../../lib/access.js';
import { listFolders, folderForCanvas } from '../../../lib/folders.js';

// GET /api/canvases — the canvases this person can see (team canvases for the team, plus their own).
export const GET = handler(async ({ locals }) => {
  requireUser(locals.user);
  const scope = canvasScope(locals.user);
  const folders = await listFolders(env.DB, locals.user);
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.name, c.url, c.share_token, c.share_enabled, c.archived, c.folder_id, c.team, c.created_at, c.updated_at,
            u.name AS created_by_name,
            (SELECT COUNT(*) FROM threads t WHERE t.canvas_id = c.id AND t.status <> 'resolved') AS open_count,
            (SELECT COUNT(*) FROM threads t WHERE t.canvas_id = c.id AND t.status = 'resolved') AS resolved_count,
            (SELECT MAX(t.updated_at) FROM threads t WHERE t.canvas_id = c.id) AS last_activity,
            (SELECT COUNT(*) FROM review_rounds r WHERE r.canvas_id = c.id AND r.seen_at IS NULL) AS new_reviews
     FROM canvases c LEFT JOIN users u ON u.id = c.created_by
     WHERE ${scope.sql}
     ORDER BY COALESCE((SELECT MAX(t.updated_at) FROM threads t WHERE t.canvas_id = c.id), c.updated_at) DESC`
  ).bind(...scope.binds).all();
  return json({ canvases: results, folders, team: locals.user.team });
});

// POST /api/canvases — { name, url, folder_id? }
export const POST = handler(async ({ request, locals }) => {
  requireUser(locals.user);
  const body = await readJson(request);
  const url = normalizeSiteUrl(body.url);
  const name = str(body.name, { max: 120, name: 'Name' }) || new URL(url).hostname.replace(/^www\./, '');
  const folderId = await folderForCanvas(env.DB, body.folder_id, locals.user, locals.user.team);
  const id = randomId(16);
  const t = now();
  await env.DB.prepare(
    `INSERT INTO canvases (id, name, url, share_token, share_enabled, archived, created_by, team, folder_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?)`
  ).bind(id, name, url, randomId(24), locals.user.id, locals.user.team ? 1 : 0, folderId, t, t).run();
  return json({ canvas: { id, name, url } }, 201);
});
