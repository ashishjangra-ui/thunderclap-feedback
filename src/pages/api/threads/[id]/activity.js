import { env } from 'cloudflare:workers';
import { handler, json } from '../../../../lib/util.js';
import { threadAccess, viewer } from '../../../../lib/access.js';
import { listEvents } from '../../../../lib/activity.js';

// GET /api/threads/:id/activity — who changed what, newest first (team or share-link guest).
export const GET = handler(async ({ params, request, locals }) => {
  const { thread, role } = await threadAccess(env.DB, params.id, { user: locals.user, request });
  return json({ events: await listEvents(env.DB, thread.id, viewer(role, locals.user)) });
});
