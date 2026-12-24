import { defineMiddleware } from 'astro:middleware';
import { env } from 'cloudflare:workers';
import { getSessionUser, SESSION_COOKIE } from './lib/auth.js';
import { fail } from './lib/util.js';
import { origins } from './lib/origins.js';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

export const onRequest = defineMiddleware(async (ctx, next) => {
  const { url, request, cookies, locals } = ctx;
  const isProxy = url.pathname.startsWith('/p/');
  locals.user = null;

  // The proxy origin serves proxied sites only — never the app, API or login.
  const o = origins(url);
  if (o.isolated && url.origin === o.proxy && !isProxy) {
    return new Response('Not found', { status: 404 });
  }

  // The proxy serves third-party HTML inside a sandbox; it never looks at the session.
  if (!isProxy) {
    const token = cookies.get(SESSION_COOKIE)?.value;
    if (token) locals.user = await getSessionUser(env.DB, token);
  }

  // CSRF: state-changing API calls must come from our own pages.
  if (url.pathname.startsWith('/api/') && !SAFE.has(request.method)) {
    if (request.headers.get('origin') !== url.origin) return fail(403, 'Bad origin');
  }

  if (url.pathname === '/app' || url.pathname.startsWith('/app/')) {
    if (!locals.user) return ctx.redirect('/login?next=' + encodeURIComponent(url.pathname + url.search));
  }

  const res = await next();
  if (!isProxy) {
    try {
      res.headers.set('X-Frame-Options', 'DENY');
      res.headers.set('X-Content-Type-Options', 'nosniff');
      res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    } catch { /* some responses have immutable headers */ }
  }
  return res;
});
