// Small shared helpers for API routes.

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** URL-safe random id (64-char alphabet, so no modulo bias). */
export function randomId(len = 16) {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  let out = '';
  for (const b of bytes) out += ALPHABET[b & 63];
  return out;
}

export const now = () => Date.now();

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

export const fail = (status, error) => json({ error }, status);

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Parse a JSON body with a size cap. Returns {} on empty input. */
export async function readJson(request, maxBytes = 64 * 1024) {
  const text = await request.text();
  if (text.length > maxBytes) throw new HttpError(413, 'Request too large');
  if (!text) return {};
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' ? v : {};
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
}

/** Wrap a route handler so thrown HttpErrors become JSON responses. */
export function handler(fn) {
  return async (ctx) => {
    try {
      return await fn(ctx);
    } catch (err) {
      if (err instanceof HttpError) return fail(err.status, err.message);
      console.error(err);
      return fail(500, 'Something went wrong');
    }
  };
}

export function str(v, { max = 500, required = false, name = 'Value' } = {}) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (required && !s) throw new HttpError(400, `${name} is required`);
  if (s.length > max) throw new HttpError(400, `${name} is too long`);
  return s;
}

export function num(v, fallback = null) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

const PRIVATE_HOST = [
  /^localhost$/i, /\.localhost$/i, /\.local$/i, /\.internal$/i,
  /^127\./, /^10\./, /^0\./, /^169\.254\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./,
  /^\[/, // IPv6 literals
];

/** Normalise a user-entered website URL. Only public http(s) sites are allowed. */
export function normalizeSiteUrl(input) {
  let raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) throw new HttpError(400, 'Website URL is required');
  if (!/^https?:\/\//i.test(raw)) raw = 'https://' + raw;
  let u;
  try { u = new URL(raw); } catch { throw new HttpError(400, 'That does not look like a valid URL'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new HttpError(400, 'Only http and https sites are supported');
  if (u.username || u.password) throw new HttpError(400, 'URLs with credentials are not supported');
  if (!u.hostname.includes('.') || PRIVATE_HOST.some((r) => r.test(u.hostname))) {
    throw new HttpError(400, 'Only public websites can be reviewed');
  }
  u.hash = '';
  return u.toString();
}

/** Page identity used for pins: pathname without trailing slash (except root). */
export function normPath(p) {
  let s = typeof p === 'string' && p ? p : '/';
  s = s.split('#')[0].split('?')[0];
  if (!s.startsWith('/')) s = '/' + s;
  if (s.length > 1) s = s.replace(/\/+$/, '');
  return s.slice(0, 1000) || '/';
}

export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
