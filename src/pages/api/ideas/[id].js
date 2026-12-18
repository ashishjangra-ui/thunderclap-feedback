import { env } from 'cloudflare:workers';
import { handler, json, readJson, str, now, HttpError } from '../../../lib/util.js';
import { listIdeas, IDEA_STATUSES, requireIdeaMember, cleanPriority } from '../../../lib/ideas.js';

async function load(id) {
  const idea = await env.DB.prepare('SELECT id, created_by FROM ideas WHERE id = ?').bind(id).first();
  if (!idea) throw new HttpError(404, 'Idea not found');
  return idea;
}
// The person who posted it can edit or delete it; ideas with no author (seeded, or the author left) are open to everyone.
const isOwner = (idea, user) => !idea.created_by || idea.created_by === user.id;

// PATCH /api/ideas/:id — { status, priority } (anyone on the board) or { title, details } (the author).
export const PATCH = handler(async ({ params, request, locals }) => {
  await requireIdeaMember(env.DB, locals.user);
  const idea = await load(params.id);
  const b = await readJson(request);
  const sets = [];
  const binds = [];
  if (b.status !== undefined) {
    if (!IDEA_STATUSES.includes(b.status)) throw new HttpError(400, 'Unknown status');
    sets.push('status = ?'); binds.push(b.status);
  }
  if (b.priority !== undefined) { sets.push('priority = ?'); binds.push(cleanPriority(b.priority)); }
  if (b.title !== undefined || b.details !== undefined) {
    if (!isOwner(idea, locals.user)) throw new HttpError(403, 'Only the person who posted this idea can edit it');
    if (b.title !== undefined) { sets.push('title = ?'); binds.push(str(b.title, { required: true, max: 120, name: 'Title' })); }
    if (b.details !== undefined) { sets.push('details = ?'); binds.push(str(b.details, { max: 2000, name: 'Details' })); }
  }
  if (!sets.length) throw new HttpError(400, 'Nothing to change');
  await env.DB.prepare(`UPDATE ideas SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).bind(...binds, now(), idea.id).run();
  const [updated] = await listIdeas(env.DB, { id: idea.id });
  return json({ idea: updated });
});

// DELETE /api/ideas/:id — the author only.
export const DELETE = handler(async ({ params, locals }) => {
  await requireIdeaMember(env.DB, locals.user);
  const idea = await load(params.id);
  if (!isOwner(idea, locals.user)) throw new HttpError(403, 'Only the person who posted this idea can delete it');
  await env.DB.prepare('DELETE FROM ideas WHERE id = ?').bind(idea.id).run();
  return json({ ok: true });
});
