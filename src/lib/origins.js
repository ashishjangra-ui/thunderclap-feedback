import { env } from 'cloudflare:workers';

/**
 * Where proxied client sites are served from.
 *
 * Recommended (production): set PROXY_ORIGIN to a separate hostname that points at this
 * same Worker (e.g. https://review.example.com) and APP_ORIGIN to the app hostname.
 * Proxied sites then run in their own real origin, so their scripts, storage and
 * embedded forms work normally, while browsers keep them away from the app's cookies.
 *
 * Fallback (no PROXY_ORIGIN): sites are served from the app origin inside a strict
 * sandbox (opaque origin). Safe, but some third-party widgets won't work.
 */
const clean = (v) => {
  try { return v ? new URL(v).origin : null; } catch { return null; }
};

export function origins(requestUrl) {
  const proxy = clean(env.PROXY_ORIGIN);
  const app = clean(env.APP_ORIGIN) || (proxy && requestUrl.origin !== proxy ? requestUrl.origin : null);
  const isolated = !!(proxy && app && proxy !== app);
  return {
    isolated,
    app: isolated ? app : requestUrl.origin,
    proxy: isolated ? proxy : requestUrl.origin,
  };
}
