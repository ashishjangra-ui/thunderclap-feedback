/**
 * Site proxy: /p/{canvasId}/{path}
 *
 * Fetches the live page from the canvas website and, with Cloudflare's streaming
 * HTMLRewriter, injects:
 *   - a <base> tag so the page's own CSS/JS/images load straight from the real site
 *   - a tiny shim so the page's scripts survive the sandbox (storage, cookies, history)
 *   - /overlay.js, which draws comment pins and talks to the review UI via postMessage
 *
 * Isolation (see lib/origins.js):
 *  - With PROXY_ORIGIN set, this route only answers on that separate origin, and only the
 *    app origin may frame it. The site runs normally in its own origin.
 *  - Without it, responses carry `Content-Security-Policy: sandbox` (no allow-same-origin),
 *    so the third-party page runs in an opaque origin and can't reach our API or cookies.
 */
import { env } from 'cloudflare:workers';
import overlaySource from '../../../scripts/overlay.js?raw';
import h2cSource from '../../../../node_modules/html2canvas-pro/dist/html2canvas-pro.min.js?raw';
import { origins } from '../../../lib/origins.js';
import { normalizeSiteUrl } from '../../../lib/util.js';

const SANDBOX_FLAGS = 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals';
const SANDBOX = `sandbox ${SANDBOX_FLAGS}`;
const OVERLAY = overlaySource.replace(/<\/script/gi, '<\\/script');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

const stripWww = (h) => h.replace(/^www\./i, '');

function securityHeaders(o) {
  // Isolated: real origin, but only our app may frame it. Fallback: opaque-origin sandbox.
  return o.isolated
    ? { 'content-security-policy': `frame-ancestors ${o.app}` }
    : { 'content-security-policy': SANDBOX };
}

function page(o, status, title, message, link) {
  const body = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${title}</title>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#0f1518;color:#fafafa;font:16px/1.5 system-ui,sans-serif;text-align:center;padding:24px">
<div><p style="font:12px monospace;letter-spacing:.12em;text-transform:uppercase;color:#abe5b1">${title}</p>
<p style="max-width:440px;color:#adbbc1">${message}</p>
${link ? `<p><a href="${link}" target="_blank" rel="noopener" style="color:#abe5b1">Open it in a new tab</a></p>` : ''}</div></body>`;
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...securityHeaders(o) },
  });
}

const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
// Safe inside a <script>: JSON with "<" escaped so it can't close the tag.
const jsLit = (v) => JSON.stringify(v).replace(/</g, '\\u003c');

function shim(origin, proxyPrefix) {
  return `<script>(function(){
var O=${jsLit(origin)},P=${jsLit(proxyPrefix)};
function mem(){var s={};return{getItem:function(k){return Object.prototype.hasOwnProperty.call(s,k)?s[k]:null},setItem:function(k,v){s[k]=String(v)},removeItem:function(k){delete s[k]},clear:function(){s={}},key:function(i){return Object.keys(s)[i]||null},get length(){return Object.keys(s).length}}}
['localStorage','sessionStorage'].forEach(function(n){try{window[n].length}catch(e){try{Object.defineProperty(window,n,{value:mem(),configurable:true})}catch(_){}}});
try{document.cookie}catch(e){var jar={};try{Object.defineProperty(Document.prototype,'cookie',{configurable:true,get:function(){return Object.keys(jar).map(function(k){return k+'='+jar[k]}).join('; ')},set:function(v){var kv=String(v).split(';')[0],i=kv.indexOf('=');if(i>0)jar[kv.slice(0,i).trim()]=kv.slice(i+1).trim()}})}catch(_){}}
function fix(u){if(u==null)return u;try{var x=new URL(String(u),document.baseURI);if(x.origin===O)return location.origin+P+x.pathname+x.search+x.hash}catch(e){}return u}
['pushState','replaceState'].forEach(function(m){var f=history[m];history[m]=function(s,t,u){var r=f.call(this,s,t,fix(u));try{window.dispatchEvent(new Event('tc:locationchange'))}catch(e){}return r}});
try{if(navigator.serviceWorker)navigator.serviceWorker.register=function(){return Promise.reject(new Error('Service workers are disabled in review mode'))}}catch(e){}
})();</script>`;
}

/*
 * Module scripts (<script type="module">, modulepreload) are always fetched with CORS.
 * Many sites only allow their own origin (e.g. an R2 bucket that allows *.webflow.io), so
 * inside the proxy those scripts fail and page-load animations never run. We serve them
 * through /p/{canvas}/__x/{host}/{path}, which keeps relative imports working (chunks
 * resolve against the same prefix) and adds `access-control-allow-origin: *`.
 */
const ASSET = '/__x/';
const ASSET_TYPES = /javascript|ecmascript|text\/css|json|wasm|font\//i;

function assetUrl(proxyBase, abs) {
  const u = new URL(abs);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  return `${proxyBase}${ASSET}${u.host}${u.pathname}${u.search}`;
}

async function proxyAsset(rest, url) {
  const m = /^\/__x\/([^/]+)(\/.*)?$/.exec(rest);
  if (!m) return new Response('Bad asset path', { status: 400 });
  let target;
  try {
    target = new URL(normalizeSiteUrl(`https://${m[1]}${m[2] || '/'}${url.search}`));
  } catch {
    return new Response('Blocked host', { status: 403 });
  }
  let res;
  try {
    res = await fetch(target.toString(), { headers: { 'user-agent': UA, accept: '*/*' } });
  } catch {
    return new Response('Upstream error', { status: 502 });
  }
  const type = res.headers.get('content-type') || '';
  // Only scripts, styles, fonts and data: this is not a general-purpose open proxy.
  if (res.ok && !ASSET_TYPES.test(type)) return new Response('Unsupported asset type', { status: 415 });
  return new Response(res.body, {
    status: res.status,
    headers: {
      'content-type': type || 'application/octet-stream',
      'access-control-allow-origin': '*',
      'cache-control': res.ok ? 'public, max-age=300' : 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

/*
 * Screenshot support for the overlay (html2canvas runs inside the proxied page):
 *  - /__h2c.js       the html2canvas library, served from this origin
 *  - /__img?url=...  images from any public host, so cross-origin <img> and CSS
 *                    backgrounds can be drawn on the canvas without tainting it
 */
const H2C = '/__h2c.js';
const IMG = '/__img';
const MAX_IMG = 10 * 1024 * 1024;

function serveH2c() {
  return new Response(h2cSource, {
    headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=86400' },
  });
}

async function proxyImage(url) {
  let target;
  try {
    target = new URL(normalizeSiteUrl(url.searchParams.get('url') || ''));
  } catch {
    return new Response('Blocked host', { status: 403 });
  }
  let res;
  try {
    res = await fetch(target.toString(), { headers: { 'user-agent': UA, accept: 'image/*' } });
  } catch {
    return new Response('Upstream error', { status: 502 });
  }
  const type = (res.headers.get('content-type') || '').toLowerCase();
  if (!res.ok) return new Response('Upstream error', { status: 502 });
  if (!type.startsWith('image/')) return new Response('Not an image', { status: 415 });
  if (Number(res.headers.get('content-length') || 0) > MAX_IMG) return new Response('Too large', { status: 413 });
  return new Response(res.body, {
    headers: {
      'content-type': type,
      'cache-control': 'public, max-age=3600',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    },
  });
}

export async function GET({ params, request, url }) {
  const o = origins(url);
  // In isolated mode the proxy only lives on the proxy origin (and the app never serves sites).
  if (o.isolated && url.origin !== o.proxy) {
    return Response.redirect(o.proxy + url.pathname + url.search, 302);
  }

  const canvas = await env.DB.prepare('SELECT id, url FROM canvases WHERE id = ?').bind(params.id).first();
  if (!canvas) return page(o, 404, 'Not found', 'This review link does not exist any more.');

  const site = new URL(canvas.url);
  const prefix = `/p/${canvas.id}`;
  const rest = url.pathname.slice(prefix.length) || '/';
  if (rest.startsWith(ASSET)) return proxyAsset(rest, url);
  if (rest === H2C) return serveH2c();
  if (rest === IMG) return proxyImage(url);
  const target = new URL(rest + url.search, site.origin);

  let res;
  try {
    res = await fetch(target.toString(), {
      redirect: 'follow',
      headers: {
        'user-agent': request.headers.get('user-agent') || UA,
        accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
        'accept-language': request.headers.get('accept-language') || 'en',
      },
    });
  } catch {
    return page(o, 502, 'Could not load the site', `We could not reach ${escAttr(site.host)}. Check the URL or try again.`, target.href);
  }

  const finalUrl = new URL(res.url || target.href);
  if (stripWww(finalUrl.hostname) !== stripWww(site.hostname)) {
    return page(o, 200, 'Left the site', `This link goes to ${escAttr(finalUrl.host)}, which is outside this canvas.`, finalUrl.href);
  }

  const type = res.headers.get('content-type') || '';
  if (!/text\/html|application\/xhtml/i.test(type)) {
    // Files (PDFs, images...) open directly from the real site.
    return Response.redirect(finalUrl.href, 302);
  }

  const proxyBase = url.origin + prefix;
  const viaProxy = (attr) => ({
    element(el) {
      const v = el.getAttribute(attr);
      if (!v) return;
      try {
        const next = assetUrl(proxyBase, new URL(v, finalUrl).href);
        if (next) el.setAttribute(attr, next);
      } catch {}
    },
  });

  const rewritten = new HTMLRewriter()
    .on('script[type="module"][src]', viaProxy('src'))
    .on('link[rel="modulepreload"][href]', viaProxy('href'))
    .on('meta[http-equiv]', {
      element(el) {
        const v = (el.getAttribute('http-equiv') || '').toLowerCase();
        if (v === 'content-security-policy' || v === 'x-frame-options' || v === 'refresh') el.remove();
      },
    })
    .on('base', { element(el) { el.remove(); } })
    .on('head', {
      element(el) {
        el.prepend(`<base href="${escAttr(finalUrl.href)}">${shim(finalUrl.origin, prefix)}`, { html: true });
      },
    })
    .on('body', {
      element(el) {
        el.append(
          `<script data-tc-app="${escAttr(o.app)}" data-tc-origin="${escAttr(finalUrl.origin)}" data-tc-proxy="${escAttr(prefix)}">${OVERLAY}</script>`,
          { html: true }
        );
      },
    })
    .transform(new Response(res.body, { status: res.status }));

  return new Response(rewritten.body, {
    status: res.status,
    headers: {
      'content-type': type,
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-robots-tag': 'noindex, nofollow',
      ...securityHeaders(o),
    },
  });
}
