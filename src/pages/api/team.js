import { env } from 'cloudflare:workers';
import { handler, json } from '../../lib/util.js';
import { requireUser } from '../../lib/access.js';

// GET /api/team — people for assignee/mention pickers (no emails).
// Team members get the team; anyone else only gets themselves.
export const GET = handler(async ({ locals }) => {
  requireUser(locals.user);
  if (!locals.user.team) return json({ team: [{ id: locals.user.id, name: locals.user.name }], me: locals.user.id });
  const { results } = await env.DB.prepare('SELECT u.id, u.name FROM users u JOIN team_members m ON m.email = lower(u.email) ORDER BY u.name COLLATE NOCASE').all();
  return json({ team: results, me: locals.user.id });
});
