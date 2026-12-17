import { env } from 'cloudflare:workers';
import { handler, json } from '../../lib/util.js';
import { requireUser } from '../../lib/access.js';

// GET /api/team — team members for assignee/mention pickers (team only, no emails).
export const GET = handler(async ({ locals }) => {
  requireUser(locals.user);
  const { results } = await env.DB.prepare('SELECT u.id, u.name FROM users u JOIN team_members m ON m.email = lower(u.email) ORDER BY u.name COLLATE NOCASE').all();
  return json({ team: results, me: locals.user.id });
});
