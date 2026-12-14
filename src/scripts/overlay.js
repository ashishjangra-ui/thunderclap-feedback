/*
 * Thunderclap Feedback overlay.
 * Injected into every proxied page. Draws comment pins, captures clicks in comment
 * mode, shows the new-comment composer, and talks to the review UI (the parent window)
 * through postMessage. Everything lives in a closed-off Shadow DOM so the site's CSS
 * can't touch it and it can't touch the site.
 */
(function () {
  'use strict';
  if (window.__tcOverlay || window.top === window) return;
  window.__tcOverlay = true;

  var script = document.currentScript;
  var APP = script.getAttribute('data-tc-app');
  var ORIGIN = script.getAttribute('data-tc-origin');
  var PROXY = script.getAttribute('data-tc-proxy');
  var siteHost = new URL(ORIGIN).hostname.replace(/^www\./, '');

  var mode = 'browse';
  var pins = [];
  var activeId = null;
  var draft = null;
  var sending = false;
  var elCache = {};

  function post(msg) { window.parent.postMessage(msg, APP); }

  // Absolute proxy URL. Must be absolute: <base href> points at the real site, so a
  // relative "/p/..." would resolve to the real site and leave the proxy.
  function proxyUrl(path) { return location.origin + PROXY + (path || '/'); }

  function pagePath() {
    var p = location.pathname.indexOf(PROXY) === 0 ? location.pathname.slice(PROXY.length) : location.pathname;
    try { p = decodeURI(p); } catch (e) {}
    if (!p) p = '/';
    if (p.length > 1) p = p.replace(/\/+$/, '');
    return p || '/';
  }

  // ---------- UI (shadow DOM) ----------
  var host = document.createElement('tc-feedback-layer');
  host.setAttribute('style', 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;display:block;');
  var root = host.attachShadow({ mode: 'closed' });
  root.innerHTML =
    '<style>' +
    ':host{all:initial}' +
    '*{box-sizing:border-box;font-family:"DM Sans",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}' +
    '.hl{position:fixed;border:2px solid #abe5b1;background:rgba(171,229,177,.08);border-radius:4px;pointer-events:none;display:none;transition:all .06s ease-out}' +
    '.pin{position:fixed;width:30px;height:30px;margin:-30px 0 0 0;border-radius:50% 50% 50% 3px;border:2px solid #0f1518;background:#abe5b1;color:#0c3c30;font:700 12px/26px "DM Mono",ui-monospace,monospace;text-align:center;cursor:pointer;pointer-events:auto;box-shadow:0 6px 18px rgba(0,0,0,.35);transition:transform .12s ease;padding:0}' +
    '.pin:hover{transform:scale(1.12)}' +
    '.pin.resolved{background:#86969d;color:#0f1518}' +
    '.pin.s-in_progress{background:#f6c08a;color:#4a2800}' +
    '.pin.s-in_review{background:#d7c1f3;color:#34155c}' +
    '.pin.active{background:#fafafa;color:#0f1518;outline:3px solid #abe5b1;outline-offset:2px}' +
    '.pin.lost{opacity:.65;border-style:dashed}' +
    '.pin.draft{background:#f6c24a;color:#0f1518;animation:pop .18s ease}' +
    '@keyframes pop{from{transform:scale(.4)}to{transform:scale(1)}}' +
    '.card{position:fixed;width:300px;background:#1a2327;color:#fafafa;border:1px solid #283b43;border-radius:12px;padding:12px;pointer-events:auto;box-shadow:0 18px 50px rgba(0,0,0,.45)}' +
    '.card[hidden]{display:none}' +
    '.card label{display:block;font:500 11px/1 "DM Mono",ui-monospace,monospace;letter-spacing:.1em;text-transform:uppercase;color:#abe5b1;margin:2px 0 8px}' +
    'textarea{width:100%;min-height:84px;resize:vertical;background:#0f1518;color:#fafafa;border:1px solid #283b43;border-radius:8px;padding:10px;font-size:14px;line-height:1.45;outline:none}' +
    'textarea:focus{border-color:#abe5b1}' +
    '.row{display:flex;gap:8px;justify-content:flex-end;align-items:center;margin-top:10px}' +
    '.hint{margin-right:auto;font:11px "DM Mono",ui-monospace,monospace;color:#86969d}' +
    '.err{color:#f65443;font-size:12px;margin-top:8px}' +
    'button.b{border:0;border-radius:999px;padding:8px 14px;font-size:13px;font-weight:600;cursor:pointer}' +
    '.b.ghost{background:transparent;color:#adbbc1}.b.ghost:hover{color:#fafafa}' +
    '.b.go{background:#abe5b1;color:#0c3c30}.b.go:hover{background:#d0edd6}.b.go[disabled]{opacity:.5;cursor:default}' +
    '</style>' +
    '<div class="hl"></div><div class="pins"></div>' +
    '<div class="card" hidden><label>New comment</label>' +
    '<textarea placeholder="Leave your feedback…" maxlength="5000"></textarea>' +
    '<div class="err" hidden></div>' +
    '<div class="row"><span class="hint">Ctrl + Enter</span><button class="b ghost" data-a="cancel">Cancel</button><button class="b go" data-a="post">Post</button></div></div>';
  document.documentElement.appendChild(host);

  var hl = root.querySelector('.hl');
  var pinLayer = root.querySelector('.pins');
  var card = root.querySelector('.card');
  var textarea = card.querySelector('textarea');
  var errBox = card.querySelector('.err');
  var postBtn = card.querySelector('[data-a="post"]');

  // ---------- anchoring ----------
  function esc(s) { return window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/[^a-zA-Z0-9_-]/g, '\\$&'); }

  function selectorFor(el) {
    var parts = [];
    var node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      var id = node.getAttribute('id');
      if (id && /^[A-Za-z][\w-]*$/.test(id) && !/\d{5,}/.test(id)) {
        try {
          if (document.querySelectorAll('#' + esc(id)).length === 1) { parts.unshift('#' + esc(id)); break; }
        } catch (e) {}
      }
      var tag = node.nodeName.toLowerCase();
      if (tag === 'body') { parts.unshift('body'); break; }
      var i = 1, sib = node;
      while ((sib = sib.previousElementSibling)) if (sib.nodeName === node.nodeName) i++;
      parts.unshift(tag + ':nth-of-type(' + i + ')');
      node = node.parentElement;
    }
    return parts.join(' > ');
  }

  function findEl(selector) {
    if (!selector) return null;
    var el = elCache[selector];
    if (el && el.isConnected) return el;
    try { el = document.querySelector(selector); } catch (e) { el = null; }
    elCache[selector] = el;
    return el;
  }

  // Viewport position of an anchor; falls back to raw document coordinates.
  function position(a) {
    var el = findEl(a.selector);
    if (el) {
      var r = el.getBoundingClientRect();
      if (r.width || r.height) {
        return { x: r.left + (a.x_pct || 0) * r.width, y: r.top + (a.y_pct || 0) * r.height, found: true };
      }
    }
    return { x: a.doc_x - window.scrollX, y: a.doc_y - window.scrollY, found: false };
  }

  // ---------- pins ----------
  var pinEls = {};

  function renderPins() {
    var keep = {};
    pins.forEach(function (p) {
      keep[p.id] = true;
      var b = pinEls[p.id];
      if (!b) {
        b = document.createElement('button');
        b.className = 'pin';
        b.addEventListener('click', function (e) {
          e.preventDefault();
          e.stopPropagation();
          post({ type: 'tc:pin-click', id: p.id });
        });
        pinLayer.appendChild(b);
        pinEls[p.id] = b;
      }
      b.textContent = String(p.number);
      b.title = '#' + p.number;
      b.dataset.status = p.status;
    });
    Object.keys(pinEls).forEach(function (id) {
      if (!keep[id]) { pinEls[id].remove(); delete pinEls[id]; }
    });
    tick(true);
  }

  var draftEl = document.createElement('div');
  draftEl.className = 'pin draft';
  draftEl.textContent = '+';
  draftEl.style.display = 'none';
  pinLayer.appendChild(draftEl);

  function placeCard(x, y) {
    var w = 300, h = card.offsetHeight || 190;
    var left = x + 22, top = y - 30;
    if (left + w > window.innerWidth - 12) left = x - w - 22;
    if (left < 12) left = 12;
    if (top + h > window.innerHeight - 12) top = window.innerHeight - h - 12;
    if (top < 12) top = 12;
    card.style.left = left + 'px';
    card.style.top = top + 'px';
  }

  // Re-position every frame: handles scrolling, sticky/transform scrollers, lazy layout.
  var lastSig = '';
  function tick(force) {
    if (document.hidden && !force) return;
    var sig = window.scrollX + ',' + window.scrollY + ',' + window.innerWidth + ',' + window.innerHeight;
    pins.forEach(function (p) {
      var b = pinEls[p.id];
      if (!b) return;
      var pos = position(p);
      b.style.left = pos.x + 'px';
      b.style.top = pos.y + 'px';
      b.className = 'pin' + (p.status === 'resolved' ? ' resolved' : ' s-' + p.status) + (p.id === activeId ? ' active' : '') + (pos.found ? '' : ' lost');
      sig += '|' + (pos.x | 0) + ',' + (pos.y | 0);
    });
    if (draft) {
      var d = position(draft);
      draftEl.style.left = d.x + 'px';
      draftEl.style.top = d.y + 'px';
      if (sig !== lastSig || force) placeCard(d.x, d.y);
    }
    lastSig = sig;
  }
  (function loop() { tick(false); requestAnimationFrame(loop); })();

  // ---------- comment mode ----------
  function setMode(m) {
    mode = m === 'comment' ? 'comment' : 'browse';
    document.documentElement.style.cursor = mode === 'comment' ? 'crosshair' : '';
    if (mode !== 'comment') { hl.style.display = 'none'; }
  }

  function isOurs(e) { return e.target === host || (e.composedPath && e.composedPath().indexOf(host) !== -1); }

  function block(e) {
    if (mode !== 'comment' || isOurs(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick', 'auxclick', 'contextmenu', 'submit', 'touchstart', 'touchend']
    .forEach(function (t) { window.addEventListener(t, block, { capture: true, passive: false }); });

  window.addEventListener('mousemove', function (e) {
    if (mode !== 'comment' || draft) return;
    var el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || el === host || el === document.documentElement || el === document.body) { hl.style.display = 'none'; return; }
    var r = el.getBoundingClientRect();
    hl.style.display = 'block';
    hl.style.left = r.left + 'px';
    hl.style.top = r.top + 'px';
    hl.style.width = r.width + 'px';
    hl.style.height = r.height + 'px';
  }, true);

  window.addEventListener('click', function (e) {
    if (isOurs(e)) return;
    if (mode === 'comment') {
      e.preventDefault();
      e.stopImmediatePropagation();
      startDraft(e.clientX, e.clientY);
      return;
    }
    handleLink(e);
  }, true);

  function startDraft(cx, cy) {
    var el = document.elementFromPoint(cx, cy) || document.body;
    var r = el.getBoundingClientRect();
    draft = {
      page_path: pagePath(),
      selector: selectorFor(el),
      x_pct: r.width ? Math.min(1, Math.max(0, (cx - r.left) / r.width)) : 0,
      y_pct: r.height ? Math.min(1, Math.max(0, (cy - r.top) / r.height)) : 0,
      doc_x: cx + window.scrollX,
      doc_y: cy + window.scrollY,
      viewport_w: window.innerWidth,
    };
    hl.style.display = 'none';
    draftEl.style.display = 'block';
    card.hidden = false;
    errBox.hidden = true;
    tick(true);
    textarea.focus();
    post({ type: 'tc:drafting', drafting: true });
  }

  function clearDraft() {
    draft = null;
    sending = false;
    postBtn.disabled = false;
    postBtn.textContent = 'Post';
    textarea.value = '';
    draftEl.style.display = 'none';
    card.hidden = true;
    post({ type: 'tc:drafting', drafting: false });
  }

  function submit() {
    var body = textarea.value.trim();
    if (!draft || sending) return;
    if (!body) { textarea.focus(); return; }
    sending = true;
    postBtn.disabled = true;
    postBtn.textContent = 'Posting…';
    errBox.hidden = true;
    post({ type: 'tc:submit', anchor: draft, body: body });
  }

  card.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('[data-a]');
    if (!a) return;
    if (a.dataset.a === 'cancel') clearDraft();
    if (a.dataset.a === 'post') submit();
  });
  textarea.addEventListener('keydown', function (e) {
    e.stopPropagation();
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); }
    if (e.key === 'Escape') clearDraft();
  });

  // Keyboard shortcuts are handled by the review UI; forward them when the page has focus.
  window.addEventListener('keydown', function (e) {
    var t = e.target;
    if (isOurs(e) || (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))) return;
    if (e.key === 'Escape' && draft) { clearDraft(); return; }
    if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'c' || e.key === 'C' || e.key === 'Escape')) {
      post({ type: 'tc:key', key: e.key });
    }
  }, true);

  // ---------- navigation in browse mode ----------
  function handleLink(e) {
    if (e.defaultPrevented || e.button !== 0) return;
    var a = e.target.closest && e.target.closest('a[href]');
    if (!a) return;
    var href = a.getAttribute('href') || '';
    if (/^(javascript:|#$)/i.test(href)) return;
    var u;
    try { u = new URL(a.href, document.baseURI); } catch (err) { return; }
    if (!/^https?:$/.test(u.protocol)) { e.preventDefault(); window.open(u.href, '_blank', 'noopener'); return; }

    var sameSite = u.hostname.replace(/^www\./, '') === siteHost;
    if (!sameSite) { e.preventDefault(); window.open(u.href, '_blank', 'noopener'); return; }

    var curPath = location.pathname.slice(PROXY.length) || '/';
    if (u.hash && u.pathname === curPath && u.search === location.search) {
      // In-page anchor: with <base> set, the browser would otherwise leave the proxy.
      e.preventDefault();
      var target = document.getElementById(decodeURIComponent(u.hash.slice(1)));
      if (target) target.scrollIntoView({ behavior: 'smooth' });
      return;
    }
    // Stop the site's own handlers (page transitions etc.) from navigating to the real URL.
    e.preventDefault();
    e.stopImmediatePropagation();
    location.href = proxyUrl(u.pathname + u.search + u.hash);
  }

  // ---------- messages from the review UI ----------
  window.addEventListener('message', function (e) {
    if (e.source !== window.parent || e.origin !== APP) return;
    var d = e.data || {};
    switch (d.type) {
      case 'tc:mode': setMode(d.mode); break;
      case 'tc:pins': pins = d.pins || []; activeId = d.activeId || null; renderPins(); break;
      case 'tc:active': activeId = d.id || null; tick(true); break;
      case 'tc:focus': focusPin(d.id); break;
      case 'tc:draft-done': clearDraft(); break;
      case 'tc:draft-cancel': if (draft) clearDraft(); break;
      case 'tc:draft-error':
        sending = false; postBtn.disabled = false; postBtn.textContent = 'Post';
        errBox.textContent = d.message || 'Could not post. Try again.'; errBox.hidden = false;
        break;
      case 'tc:goto': location.href = proxyUrl(d.path); break;
      case 'tc:reload': location.reload(); break;
    }
  });

  function focusPin(id) {
    var p = pins.filter(function (x) { return x.id === id; })[0];
    if (!p) return;
    activeId = id;
    var el = findEl(p.selector);
    if (el && el.getBoundingClientRect().height) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else {
      window.scrollTo({ top: Math.max(0, p.doc_y - window.innerHeight / 2), behavior: 'smooth' });
    }
    tick(true);
  }

  // ---------- tell the parent where we are ----------
  var lastPath = null;
  function announce() {
    var p = pagePath();
    if (p === lastPath) return;
    lastPath = p;
    elCache = {};
    post({ type: 'tc:ready', path: p, title: document.title, search: location.search });
  }
  announce();
  window.addEventListener('popstate', announce);
  window.addEventListener('tc:locationchange', announce);
  setInterval(announce, 800);
})();
