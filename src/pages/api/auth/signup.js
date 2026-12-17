import { env } from 'cloudflare:workers';
import { handler, json, readJson, str, randomId, now, HttpError } from '../../../lib/util.js';
import { hashPassword, createSession, setSessionCookie, isTeamEmail, NOT_INVITED } from '../../../lib/auth.js';

export const POST = handler(async ({ request, cookies, url }) => {
  const body = await readJson(request);
  const name = str(body.name, { required: true, max: 80, name: 'Name' });
  const email = str(body.email, { required: true, max: 200, name: 'Email' }).toLowerCase();
  const password = typeof body.password === 'string' ? body.password : '';

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email');
  if (password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
  if (password.length > 200) throw new HttpError(400, 'Password is too long');

  const allowed = String(env.ALLOWED_EMAIL_DOMAINS || '')
    .split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
  if (allowed.length && !allowed.includes(email.split('@')[1])) {
    throw new HttpError(403, 'Sign-up is limited to team email addresses');
  }

  if (!(await isTeamEmail(env.DB, email))) throw new HttpError(403, NOT_INVITED);

  const exists = await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first();
  if (exists) throw new HttpError(409, 'An account with that email already exists');

  const id = randomId();
  await env.DB.prepare('INSERT INTO users (id, email, name, pass_hash, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(id, email, name, await hashPassword(password), now()).run();

  const { token, expires } = await createSession(env.DB, id);
  setSessionCookie(cookies, url, token, expires);
  return json({ user: { id, email, name } }, 201);
});
