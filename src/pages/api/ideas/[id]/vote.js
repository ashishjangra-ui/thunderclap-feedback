import { env } from 'cloudflare:workers';
import { handler, json, now, HttpError } from '../../../../lib/util.js';
import { listIdeas, requireIdeaMember } from '../../../../lib/ideas.js';

// POST /api/ideas/:id/vote — adds my vote, or takes it back if I already voted.
export const POST = handler(async ({ params, locals }) => {
  await requireIdeaMember(env.DB, locals.user);
  const idea = await env.DB.prepare('SELECT id FROM ideas WHERE id = ?').bind(params.id).first();
  if (!idea) throw new HttpError(404, 'Idea not found');
  const removed = await env.DB.prepare('DELETE FROM idea_votes WHERE idea_id = ? AND user_id = ?').bind(idea.id, locals.user.id).run();
  if (!removed.meta.changes) {
    await env.DB.prepare('INSERT OR IGNORE INTO idea_votes (idea_id, user_id, created_at) VALUES (?, ?, ?)')
      .bind(idea.id, locals.user.id, now()).run();
  }
  const [updated] = await listIdeas(env.DB, { id: idea.id });
  return json({ idea: updated });
});
