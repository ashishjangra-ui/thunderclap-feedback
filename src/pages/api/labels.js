import { env } from 'cloudflare:workers';
import { handler, json, readJson, now, HttpError } from '../../lib/util.js';
import { LABEL_COLORS, listLabels, cleanLabelName } from '../../lib/labels.js';

function requireUser(locals) {
  if (!locals.user) throw new HttpError(401, 'Sign in required');
}

// GET /api/labels — the workspace label list (team only; guests get labels with the threads).
export const GET = handler(async ({ locals }) => {
  requireUser(locals);
  return json({ labels: await listLabels(env.DB) });
});

// POST /api/labels — { name, color } create (or recolour, if it exists) a label.
export const POST = handler(async ({ request, locals }) => {
  requireUser(locals);
  const b = await readJson(request);
  const name = cleanLabelName(b.name);
  const color = LABEL_COLORS.includes(b.color) ? b.color : 'gray';
  await env.DB.prepare(
    `INSERT INTO labels (name, color, created_at) VALUES (?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET color = excluded.color`
  ).bind(name, color, now()).run();
  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM labels').first();
  if (count.n > 500) throw new HttpError(400, 'Too many labels');
  return json({ labels: await listLabels(env.DB) }, 201);
});
