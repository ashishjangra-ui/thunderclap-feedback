import { env } from 'cloudflare:workers';
import { handler, json, readJson, str, HttpError } from '../../../lib/util.js';
import { verifyPassword, createSession, setSessionCookie, isTeamEmail, NOT_INVITED } from '../../../lib/auth.js';

export const POST = handler(async ({ request, cookies, url }) => {
  const body = await readJson(request);
  const email = str(body.email, { required: true, max: 200, name: 'Email' }).toLowerCase();
  const password = typeof body.password === 'string' ? body.password.slice(0, 200) : '';

  const user = await env.DB.prepare('SELECT id, email, name, pass_hash FROM users WHERE email = ?').bind(email).first();
  if (!user || !(await verifyPassword(password, user.pass_hash))) {
    throw new HttpError(401, 'Email or password is incorrect');
  }

  // Right password but no longer (or never) on the team list.
  if (!(await isTeamEmail(env.DB, user.email))) throw new HttpError(403, NOT_INVITED);

  const { token, expires } = await createSession(env.DB, user.id);
  setSessionCookie(cookies, url, token, expires);
  return json({ user: { id: user.id, email: user.email, name: user.name } });
});
