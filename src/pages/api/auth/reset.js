import { env } from 'cloudflare:workers';
import { handler, json, readJson, now, HttpError } from '../../../lib/util.js';
import { sha256, hashPassword, createSession, setSessionCookie } from '../../../lib/auth.js';

/** POST /api/auth/reset — { token, password }. Sets the new password and signs the user in. */
export const POST = handler(async ({ request, cookies, url }) => {
  const b = await readJson(request);
  const token = typeof b.token === 'string' ? b.token.slice(0, 100) : '';
  const password = typeof b.password === 'string' ? b.password : '';
  if (password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
  if (password.length > 200) throw new HttpError(400, 'Password is too long');

  const hash = await sha256(token);
  const t = now();
  const row = await env.DB.prepare(
    'SELECT r.user_id, r.expires_at, r.used_at, u.email, u.name FROM password_resets r JOIN users u ON u.id = r.user_id WHERE r.token_hash = ?'
  ).bind(hash).first();
  if (!token || !row || row.used_at || row.expires_at < t) {
    throw new HttpError(400, 'This reset link has expired or was already used. Ask for a new one.');
  }

  // New password, every old session and reset link invalidated, then sign in fresh.
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET pass_hash = ? WHERE id = ?').bind(await hashPassword(password), row.user_id),
    env.DB.prepare('UPDATE password_resets SET used_at = ? WHERE token_hash = ?').bind(t, hash),
    env.DB.prepare('DELETE FROM password_resets WHERE user_id = ? AND token_hash <> ?').bind(row.user_id, hash),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(row.user_id),
  ]);
  const { token: session, expires } = await createSession(env.DB, row.user_id);
  setSessionCookie(cookies, url, session, expires);
  return json({ user: { id: row.user_id, email: row.email, name: row.name } });
});
