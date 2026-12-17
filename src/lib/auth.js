import { randomId, now } from './util.js';

export const SESSION_COOKIE = 'tc_session';
const SESSION_DAYS = 30;
const ITERATIONS = 100000; // the PBKDF2 maximum on Workers

const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const bits = await pbkdf2(password, salt, ITERATIONS);
  return `pbkdf2$${ITERATIONS}$${b64(salt)}$${b64(bits)}`;
}

export async function verifyPassword(password, stored) {
  const [scheme, iter, salt, hash] = String(stored).split('$');
  if (scheme !== 'pbkdf2') return false;
  const bits = new Uint8Array(await pbkdf2(password, unb64(salt), Number(iter)));
  const expected = unb64(hash);
  if (bits.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < bits.length; i++) diff |= bits[i] ^ expected[i];
  return diff === 0;
}

/** True if this email is on the team invite list. */
export async function isTeamEmail(db, email) {
  return !!(await db.prepare('SELECT 1 FROM team_members WHERE email = ?').bind(String(email || '').toLowerCase()).first());
}

export const NOT_INVITED = "This email isn't on the Thunderclap team list. Ask the person who runs the tool to invite you.";

export async function sha256(text) {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Session id stored in D1 is the SHA-256 of the cookie token, so a DB leak can't be replayed. */
export async function createSession(db, userId) {
  const token = randomId(32);
  const expires = now() + SESSION_DAYS * 864e5;
  await db.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(await sha256(token), userId, expires).run();
  return { token, expires };
}

export async function getSessionUser(db, token) {
  if (!token || token.length > 100) return null;
  const row = await db.prepare(
    `SELECT u.id, u.email, u.name, s.expires_at FROM sessions s
     JOIN users u ON u.id = s.user_id
     JOIN team_members m ON m.email = lower(u.email)
     WHERE s.id = ?`
  ).bind(await sha256(token)).first();
  if (!row || row.expires_at < now()) return null;
  return { id: row.id, email: row.email, name: row.name };
}

export async function deleteSession(db, token) {
  if (token) await db.prepare('DELETE FROM sessions WHERE id = ?').bind(await sha256(token)).run();
}

export function setSessionCookie(cookies, url, token, expires) {
  cookies.set(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: url.protocol === 'https:',
    expires: new Date(expires),
  });
}
