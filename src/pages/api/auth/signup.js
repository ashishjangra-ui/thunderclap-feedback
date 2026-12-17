import { env } from 'cloudflare:workers';
import { handler, json, readJson, str, randomId, now, HttpError } from '../../../lib/util.js';
import { hashPassword, createSession, setSessionCookie } from '../../../lib/auth.js';

export const POST = handler(async ({ request, cookies, url }) => {
  const body = await readJson(request);
  const name = str(body.name, { required: true, max: 80, name: 'Name' });
  const email = str(body.email, { required: true, max: 200, name: 'Email' }).toLowerCase();
  const password = typeof body.password === 'string' ? body.password : '';

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email');
  if (password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
  if (password.length > 200) throw new HttpError(400, 'Password is too long');

  // Anyone can sign up. People on team_members get the shared team canvases;
  // everyone else gets a private space with only the canvases they create.
  const exists = await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first();
  if (exists) throw new HttpError(409, 'An account with that email already exists');

  const id = randomId();
  await env.DB.prepare('INSERT INTO users (id, email, name, pass_hash, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(id, email, name, await hashPassword(password), now()).run();

  const { token, expires } = await createSession(env.DB, id);
  setSessionCookie(cookies, url, token, expires);
  return json({ user: { id, email, name } }, 201);
});
