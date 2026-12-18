import { env } from 'cloudflare:workers';
import { handler, json, readJson, str, randomId, now } from '../../../lib/util.js';
import { listIdeas, requireIdeaMember, cleanPriority } from '../../../lib/ideas.js';

// GET /api/ideas — all ideas with who voted (team only).
export const GET = handler(async ({ locals }) => {
  await requireIdeaMember(env.DB, locals.user);
  return json({ ideas: await listIdeas(env.DB), me: locals.user.id });
});

// POST /api/ideas — { title, details?, priority? }. The author's vote is added automatically.
export const POST = handler(async ({ request, locals }) => {
  await requireIdeaMember(env.DB, locals.user);
  const b = await readJson(request);
  const title = str(b.title, { required: true, max: 120, name: 'Title' });
  const details = str(b.details, { max: 2000, name: 'Details' });
  const priority = b.priority === undefined ? null : cleanPriority(b.priority);
  const id = randomId();
  const t = now();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO ideas (id, title, details, status, priority, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, title, details, 'new', priority, locals.user.id, t, t),
    env.DB.prepare('INSERT INTO idea_votes (idea_id, user_id, created_at) VALUES (?, ?, ?)').bind(id, locals.user.id, t),
  ]);
  const [idea] = await listIdeas(env.DB, { id });
  return json({ idea }, 201);
});
