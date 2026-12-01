import { env } from 'cloudflare:workers';
import { handler, json } from '../../../lib/util.js';
import { deleteSession, SESSION_COOKIE } from '../../../lib/auth.js';

export const POST = handler(async ({ cookies }) => {
  await deleteSession(env.DB, cookies.get(SESSION_COOKIE)?.value);
  cookies.delete(SESSION_COOKIE, { path: '/' });
  return json({ ok: true });
});
