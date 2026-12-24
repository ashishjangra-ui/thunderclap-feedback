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
  var shot = null;      // Promise<{canvas,mark,scale}|null> screenshot of the drafted spot
  var files = [];       // attachments picked in the composer: {file, url}
  var team = false;     // labels and private/public are only offered to the team
  var allLabels = [];   // [{name, color}] from the review UI
  var isPrivate = false;
  var picked = [];      // label names chosen for the new comment
  var kept = null;      // what was in the popup when it was closed without posting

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
    '.pin.s-client_input{background:#a9d3f7;color:#0b2f52}' +
    '.pin.s-in_review{background:#d7c1f3;color:#34155c}' +
    '.pin.active{background:#fafafa;color:#0f1518;outline:3px solid #abe5b1;outline-offset:2px}' +
    '.pin.lost{opacity:.65;border-style:dashed}' +
    '.pin.draft{background:#f6c24a;color:#0f1518;animation:pop .18s ease}' +
    '@keyframes pop{from{transform:scale(.4)}to{transform:scale(1)}}' +
    '.card{color-scheme:dark;position:fixed;width:300px;background:#1a2327;color:#fafafa;border:1px solid #283b43;border-radius:12px;padding:12px;pointer-events:auto;box-shadow:0 18px 50px rgba(0,0,0,.45)}' +
    '.card[hidden]{display:none}' +
    '.card label{display:block;font:500 11px/1 "DM Mono",ui-monospace,monospace;letter-spacing:.1em;text-transform:uppercase;color:#abe5b1;margin:2px 0 8px}' +
    'textarea{width:100%;min-height:84px;resize:vertical;background:#0f1518;color:#fafafa;border:1px solid #283b43;border-radius:8px;padding:10px;font-size:14px;line-height:1.45;outline:none}' +
    'textarea:focus{border-color:#abe5b1}' +
    '.row{display:flex;gap:4px;align-items:center;margin-top:8px}.sp{flex:1}' +
    '.head{display:flex;align-items:center;justify-content:space-between;margin:-4px -4px 4px 0}.card .head label{margin:0}' +
    '.err{color:#f65443;font-size:12px;margin-top:8px}' +
    'button.b{border:0;border-radius:999px;padding:8px 14px;font-size:13px;font-weight:600;cursor:pointer}' +
    '.b.go{display:block;width:100%;margin-top:10px;padding:10px 14px;background:#abe5b1;color:#0c3c30}.b.go:hover{background:#d0edd6}.b.go[disabled]{opacity:.5;cursor:default}' +
    '.clip{border:0;background:transparent;color:#adbbc1;cursor:pointer;padding:4px;border-radius:6px;display:grid;place-items:center}.clip:hover,.clip[aria-expanded="true"]{color:#abe5b1;background:#0f1518}' +
    '[hidden]{display:none!important}' +
    '.vis{display:inline-flex;align-items:center;gap:2px;border:1px solid #283b43;border-radius:8px;padding:2px}' +
    '.vis button{border:0;background:transparent;color:#adbbc1;font-size:12px;padding:4px 9px;border-radius:6px;cursor:pointer}.vis button:hover{color:#fafafa}' +
    '.vis button[aria-pressed="true"]{background:#abe5b1;color:#0c3c30;font-weight:600}' +
    '.vis button[data-v="private"][aria-pressed="true"]{background:#f6c24a;color:#0f1518}' +
    '.chips{display:flex;flex-wrap:wrap;gap:5px;margin-top:8px}.chips:empty{display:none}' +
    '.chip{display:inline-flex;align-items:center;gap:5px;border:1px solid #283b43;background:#0f1518;color:#fafafa;border-radius:999px;padding:3px 6px 3px 8px;font-size:12px;cursor:pointer;max-width:100%}.chip:hover{border-color:#adbbc1}' +
    '.d{width:9px;height:9px;border-radius:50%;flex:none}' +
    '.labels{margin-top:8px;border:1px solid #283b43;border-radius:8px;background:#0f1518;padding:6px}' +
    '.labels input{width:100%;border:0;border-bottom:1px solid #283b43;background:transparent;color:#fafafa;font-size:13px;padding:6px;outline:none}' +
    '.lb-list{max-height:150px;overflow:auto;margin-top:4px}' +
    '.lb-list button{display:flex;align-items:center;gap:8px;width:100%;border:0;background:transparent;color:#fafafa;text-align:left;font-size:13px;padding:6px;border-radius:6px;cursor:pointer}.lb-list button:hover,.lb-list button:focus-visible{background:#283b43;outline:none}' +
    '.lb-list span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.lb-list p{margin:0;padding:6px;color:#86969d;font-size:12px}' +
    '.files{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}.files:empty{display:none}' +
    '.f{position:relative;width:52px;height:52px;border-radius:8px;border:1px solid #283b43;background:#0f1518;overflow:hidden;display:grid;place-items:center;font:600 10px "DM Mono",ui-monospace,monospace;color:#adbbc1}' +
    '.f img{width:100%;height:100%;object-fit:cover}' +
    '.f button{position:absolute;top:2px;right:2px;width:16px;height:16px;border:0;border-radius:50%;background:rgba(0,0,0,.7);color:#fff;padding:0;cursor:pointer;display:grid;place-items:center}' +
    '.card.drop{outline:2px dashed #abe5b1;outline-offset:-4px}' +
    '.tc[hidden]{display:none}.tc{display:grid;gap:6px;margin-bottom:8px}' +
    '.tc small{font:500 10px/1 "DM Mono",ui-monospace,monospace;letter-spacing:.1em;text-transform:uppercase;color:#86969d}' +
    '.orig{max-height:84px;overflow:auto;background:rgba(246,84,67,.12);border:1px solid rgba(246,84,67,.35);border-radius:8px;padding:8px 10px;font-size:13px;line-height:1.45;color:#f3b7b0;text-decoration:line-through;white-space:pre-wrap;word-break:break-word}' +
    'textarea.sug{min-height:70px;background:rgba(171,229,177,.08);border-color:rgba(171,229,177,.45)}' +
    '.mention-list{position:absolute;left:12px;right:12px;background:#0f1518;border:1px solid #283b43;border-radius:8px;padding:4px;max-height:180px;overflow:auto;z-index:2}' +
    '.mention-list[hidden]{display:none}' +
    '.mention-list button{display:block;width:100%;text-align:left;border:0;background:transparent;color:#fafafa;padding:6px 8px;border-radius:6px;font-size:13px;cursor:pointer}' +
    '.mention-list button.on,.mention-list button:hover{background:#283b43}' +
    '</style>' +
    '<div class="hl"></div><div class="pins"></div>' +
    '<div class="card" hidden><div class="head"><label>New comment</label><button class="clip" data-a="cancel" type="button" title="Discard" aria-label="Discard comment"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg></button></div>' +
    '<div class="tc" hidden><small>Original</small><div class="orig"></div><small>Your suggestion</small>' +
    '<textarea class="sug" maxlength="5000" aria-label="Suggested text"></textarea><small>Note</small></div>' +
    '<textarea class="note" placeholder="Leave your feedback…" maxlength="5000"></textarea>' +
    '<div class="mention-list" hidden role="listbox"></div>' +
    '<div class="chips"></div><div class="files"></div>' +
    '<div class="labels" hidden><input type="text" maxlength="30" placeholder="Search or create a label…" aria-label="Search or create a label" autocomplete="off"><div class="lb-list"></div></div>' +
    '<input type="file" multiple accept="image/png,image/jpeg,image/gif,image/webp,application/pdf" hidden>' +
    '<div class="err" hidden></div>' +
    '<div class="row"><span class="vis" hidden role="group" aria-label="Who can see this"><button type="button" data-v="public" title="Clients can see this">Public</button><button type="button" data-v="private" title="Only your team can see this">Private</button></span><span class="sp"></span>' +
    '<button class="clip" data-a="labels" type="button" title="Labels" aria-label="Labels" aria-expanded="false" hidden><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8Z"/><path d="M7.8 7.8h.01"/></svg></button>' +
    '<button class="clip" data-a="attach" type="button" title="Attach images or PDF (or paste)" aria-label="Attach files"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.4 11.6-8.5 8.5a5.5 5.5 0 0 1-7.8-7.8l8.5-8.5a3.7 3.7 0 0 1 5.2 5.2l-8.5 8.5a1.8 1.8 0 0 1-2.6-2.6l7.8-7.8"/></svg></button></div><button class="b go" data-a="post" type="button" title="Ctrl + Enter">Post comment</button></div>';
  document.documentElement.appendChild(host);

  var hl = root.querySelector('.hl');
  var pinLayer = root.querySelector('.pins');
  var card = root.querySelector('.card');
  var textarea = card.querySelector('textarea.note');
  var cardLabel = card.querySelector('label');
  var tcBox = card.querySelector('.tc');
  var origBox = card.querySelector('.orig');
  var sugArea = card.querySelector('textarea.sug');
  var mentionList = card.querySelector('.mention-list');
  var textChange = null; // {original} while drafting a text change
  var ignoreClick = false;
  var people = [];       // names for @mention autocomplete (sent by the review UI)
  var errBox = card.querySelector('.err');
  var postBtn = card.querySelector('[data-a="post"]');
  var filesBox = card.querySelector('.files');
  var fileInput = card.querySelector('input[type="file"]');
  var visBox = card.querySelector('.vis');
  var chipBox = card.querySelector('.chips');
  var labelBtn = card.querySelector('[data-a="labels"]');
  var labelBox = card.querySelector('.labels');
  var labelInput = labelBox.querySelector('input');
  var labelList = labelBox.querySelector('.lb-list');

  // ---------- labels + private/public (team) ----------
  var COLORS = { blue: '#a9d6f5', gray: '#cfd4d6', lime: '#cdeb8b', yellow: '#f5e07a', lilac: '#ecc0f4', periwinkle: '#bfcaf6', salmon: '#f7b4ae', mint: '#98e0c1', cyan: '#96e4ec', peach: '#f8cd9c', pink: '#f6b3cf' };
  function same(a, b) { return a.toLowerCase() === b.toLowerCase(); }
  function hasLabel(n) { return picked.some(function (x) { return same(x, n); }); }
  function dot(name) {
    var l = allLabels.filter(function (x) { return same(x.name, name); })[0];
    var i = document.createElement('i');
    i.className = 'd';
    i.style.background = (l && COLORS[l.color]) || COLORS.gray;
    return i;
  }
  function renderMeta() {
    visBox.hidden = labelBtn.hidden = !team;
    visBox.querySelectorAll('button').forEach(function (b) { b.setAttribute('aria-pressed', String((b.dataset.v === 'private') === isPrivate)); });
    chipBox.textContent = '';
    picked.forEach(function (n) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'chip'; b.title = 'Remove label'; b.setAttribute('aria-label', 'Remove label ' + n);
      b.appendChild(dot(n));
      b.appendChild(document.createTextNode(n + ' ×'));
      b.addEventListener('click', function () { toggleLabel(n); });
      chipBox.appendChild(b);
    });
    if (!labelBox.hidden) renderLabels();
    if (draft) tick(true);
  }
  function toggleLabel(n) {
    if (hasLabel(n)) picked = picked.filter(function (x) { return !same(x, n); });
    else if (picked.length < 10) picked.push(n);
    renderMeta();
  }
  function renderLabels() {
    var q = labelInput.value.trim();
    var names = allLabels.map(function (l) { return l.name; });
    picked.forEach(function (n) { if (!names.some(function (x) { return same(x, n); })) names.push(n); });
    var hits = names.filter(function (n) { return n.toLowerCase().indexOf(q.toLowerCase()) !== -1; });
    labelList.textContent = '';
    hits.forEach(function (n) {
      var b = document.createElement('button');
      b.type = 'button'; b.setAttribute('aria-pressed', String(hasLabel(n)));
      var t = document.createElement('span'); t.textContent = n;
      b.appendChild(dot(n)); b.appendChild(t);
      if (hasLabel(n)) b.insertAdjacentHTML('beforeend', '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="#abe5b1" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>');
      b.addEventListener('click', function () { toggleLabel(n); });
      labelList.appendChild(b);
    });
    if (q && !names.some(function (n) { return same(n, q); })) {
      var add = document.createElement('button');
      add.type = 'button'; add.textContent = 'Create “' + q + '”';
      add.addEventListener('click', function () { labelInput.value = ''; toggleLabel(q); labelInput.focus(); });
      labelList.appendChild(add);
    } else if (!hits.length) {
      var p = document.createElement('p'); p.textContent = 'No labels yet. Type a name to create one.';
      labelList.appendChild(p);
    }
  }
  function showLabels(on) {
    labelBox.hidden = !on;
    labelBtn.setAttribute('aria-expanded', String(on));
    labelInput.value = '';
    if (on) { renderLabels(); labelInput.focus(); }
    if (draft) tick(true);
  }
  visBox.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-v]');
    if (b) { isPrivate = b.dataset.v === 'private'; renderMeta(); }
  });
  labelInput.addEventListener('input', renderLabels);
  labelInput.addEventListener('keydown', function (e) {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); var b = labelInput.value.trim() && labelList.querySelector('button'); if (b) { b.click(); labelInput.value = ''; renderLabels(); } }
    if (e.key === 'Escape') { e.preventDefault(); showLabels(false); textarea.focus(); }
  });

  // ---------- attachments ----------
  var OK_TYPES = /^(image\/(png|jpeg|gif|webp)|application\/pdf)$/;
  function showErr(msg) { errBox.textContent = msg; errBox.hidden = false; }
  function addFiles(list) {
    for (var i = 0; i < list.length; i++) {
      var f = list[i];
      if (files.length >= 10) { showErr('Up to 10 files per comment.'); break; }
      if (!OK_TYPES.test(f.type)) { showErr('Only PNG, JPG, GIF, WebP and PDF files.'); continue; }
      if (f.size > 10 * 1024 * 1024) { showErr(f.name + ' is over 10 MB.'); continue; }
      files.push({ file: f, url: /^image\//.test(f.type) ? URL.createObjectURL(f) : null });
    }
    renderFiles();
  }
  function renderFiles() {
    filesBox.textContent = '';
    files.forEach(function (f, i) {
      var d = document.createElement('div');
      d.className = 'f';
      d.title = f.file.name;
      if (f.url) { var im = document.createElement('img'); im.src = f.url; im.alt = ''; d.appendChild(im); }
      else d.appendChild(document.createTextNode('PDF'));
      var x = document.createElement('button');
      x.type = 'button'; x.innerHTML = '<svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>'; x.setAttribute('aria-label', 'Remove ' + f.file.name);
      x.addEventListener('click', function () { if (f.url) URL.revokeObjectURL(f.url); files.splice(i, 1); renderFiles(); });
      d.appendChild(x);
      filesBox.appendChild(d);
    });
    if (draft) tick(true);
  }
  function clearFiles() { files.forEach(function (f) { if (f.url) URL.revokeObjectURL(f.url); }); files = []; renderFiles(); }
  fileInput.addEventListener('change', function () { addFiles(fileInput.files); fileInput.value = ''; });
  textarea.addEventListener('paste', function (e) {
    var items = (e.clipboardData && e.clipboardData.files) || [];
    if (items.length) { e.preventDefault(); addFiles(items); }
  });
  card.addEventListener('dragover', function (e) { e.preventDefault(); card.classList.add('drop'); });
  card.addEventListener('dragleave', function () { card.classList.remove('drop'); });
  card.addEventListener('drop', function (e) {
    e.preventDefault(); card.classList.remove('drop');
    if (e.dataTransfer && e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
  });

  // ---------- screenshot of the pinned spot ----------
  var h2cLoad = null;
  function loadH2c() {
    if (typeof window.html2canvas === 'function') return Promise.resolve(window.html2canvas);
    if (h2cLoad) return h2cLoad;
    h2cLoad = new Promise(function (resolve, reject) {
      // Keep the library off a site's AMD loader so it lands on window.
      var amd = window.define;
      try { window.define = undefined; } catch (e) {}
      var sc = document.createElement('script');
      sc.src = proxyUrl('/__h2c.js');
      sc.onload = function () {
        try { window.define = amd; } catch (e) {}
        typeof window.html2canvas === 'function' ? resolve(window.html2canvas) : reject(new Error('no html2canvas'));
      };
      sc.onerror = function () { try { window.define = amd; } catch (e) {} reject(new Error('load failed')); };
      document.head.appendChild(sc);
    });
    h2cLoad.catch(function () { h2cLoad = null; });
    return h2cLoad;
  }

  // What the comment points at, in viewport pixels: the selected lines, the clicked element,
  // or (when that element fills most of the screen) a spot around the click.
  function markFor(el, cx, cy, lineRects) {
    var vw = window.innerWidth, vh = window.innerHeight;
    function clip(r) {
      var l = Math.max(0, r.left), t = Math.max(0, r.top);
      return { x: l, y: t, w: Math.min(vw, r.right) - l, h: Math.min(vh, r.bottom) - t };
    }
    var lines = (lineRects || []).map(clip).filter(function (r) { return r.w > 1 && r.h > 1; });
    var box = null;
    if (lines.length) {
      var x1 = vw, y1 = vh, x2 = 0, y2 = 0;
      lines.forEach(function (r) {
        x1 = Math.min(x1, r.x); y1 = Math.min(y1, r.y);
        x2 = Math.max(x2, r.x + r.w); y2 = Math.max(y2, r.y + r.h);
      });
      box = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    } else {
      // A click on a button's label is about the button.
      var ctl = el.closest && el.closest('a,button,[role="button"],label,input,select,textarea');
      if (ctl) { var c = clip(ctl.getBoundingClientRect()); if (c.w * c.h < vw * vh * 0.2) el = ctl; }
      box = clip(el.getBoundingClientRect());
      var inside = cx >= box.x && cx <= box.x + box.w && cy >= box.y && cy <= box.y + box.h;
      if (!inside || box.w < 2 || box.h < 2 || box.w * box.h > vw * vh * 0.45) {
        var s = Math.min(90, vw / 4);
        box = clip({ left: cx - s, right: cx + s, top: cy - s * 0.7, bottom: cy + s * 0.7 });
      }
    }
    // On small things the pin would hide what it points at, so rest it on the outline's top edge.
    if (box.h < 70 && box.y > 56) cy = box.y - 5;
    return { box: box, lines: lines, px: cx, py: cy, vw: vw, vh: vh };
  }

  // Same thing as 0..1 fractions of the screenshot, so the sidebar can zoom its preview to it.
  function focusOf(m) {
    return { x: m.box.x / m.vw, y: m.box.y / m.vh, w: m.box.w / m.vw, h: m.box.h / m.vh, px: m.px / m.vw, py: m.py / m.vh };
  }

  // Captures what the reviewer sees (the viewport). The marks are drawn later, once the comment has a number.
  function capture(mark) {
    var vw = mark.vw, vh = mark.vh;
    var scale = Math.min(window.devicePixelRatio || 1, 1600 / vw);
    return loadH2c().then(function (h2c) {
      return h2c(document.documentElement, {
        x: window.scrollX, y: window.scrollY, width: vw, height: vh,
        windowWidth: vw, windowHeight: vh, scale: scale,
        proxy: proxyUrl('/__img'), useCORS: false, allowTaint: false,
        imageTimeout: 8000, logging: false,
        ignoreElements: function (el) { return el === host || el.tagName === 'TC-FEEDBACK-LAYER'; },
      });
    }).then(function (canvas) { return { canvas: canvas, mark: mark, scale: scale }; }).catch(function () { return null; });
  }

  function boxPath(g, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
  }

  // Dims the page, outlines what the comment is about and puts the numbered pin on the exact spot.
  function annotate(shot, number) {
    var canvas = shot.canvas, k = shot.scale, m = shot.mark, g = canvas.getContext('2d');
    var W = canvas.width, H = canvas.height, pad = 6;
    var bx = Math.max(2, m.box.x - pad) * k, by = Math.max(2, m.box.y - pad) * k;
    var bw = Math.min(m.vw - 2, m.box.x + m.box.w + pad) * k - bx, bh = Math.min(m.vh - 2, m.box.y + m.box.h + pad) * k - by;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;

    g.beginPath();
    g.rect(0, 0, W, H);
    boxPath(g, bx, by, bw, bh, 8 * k);
    g.fillStyle = 'rgba(15,21,24,.42)';
    g.fill('evenodd');

    g.fillStyle = 'rgba(246,194,74,.38)';
    m.lines.forEach(function (r) { g.fillRect(r.x * k, r.y * k, r.w * k, r.h * k); });

    // Dark under yellow, so the outline shows on any background.
    g.beginPath(); boxPath(g, bx, by, bw, bh, 8 * k);
    g.lineWidth = 6 * k; g.strokeStyle = '#0f1518'; g.stroke();
    g.lineWidth = 3 * k; g.strokeStyle = '#f6c24a'; g.stroke();

    // Pin: its tip touches the clicked spot; it flips when it would leave the picture.
    var r = 22 * k, tx = m.px * k, ty = m.py * k;
    var dx = tx + 2 * r > W ? -1 : 1, dy = ty - 2 * r < 0 ? 1 : -1;
    var cx = tx + dx * r, cy = ty + dy * r;
    g.shadowColor = 'rgba(0,0,0,.45)'; g.shadowBlur = 12 * k; g.shadowOffsetY = 3 * k;
    g.beginPath();
    g.arc(cx, cy, r, 0, Math.PI * 2);
    g.fillStyle = '#f6c24a'; g.fill();
    g.shadowColor = 'transparent'; g.shadowBlur = 0; g.shadowOffsetY = 0;
    g.fillRect(Math.min(tx, cx), Math.min(ty, cy), r, r); // square corner = the pin's tip
    g.beginPath(); g.arc(cx, cy, r - k, 0, Math.PI * 2);
    g.lineWidth = 2.5 * k; g.strokeStyle = '#0f1518'; g.stroke();
    if (number) {
      var label = String(number);
      g.fillStyle = '#0f1518';
      g.font = '700 ' + (label.length > 2 ? 15 : 19) * k + 'px ui-sans-serif,system-ui,"Segoe UI",sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(label, cx, cy + k);
    }
    return new Promise(function (resolve) {
      canvas.toBlob(function (b) {
        if (b && b.type === 'image/webp') return resolve({ blob: b, w: W, h: H });
        canvas.toBlob(function (j) { resolve(j ? { blob: j, w: W, h: H } : null); }, 'image/jpeg', 0.85);
      }, 'image/webp', 0.85);
    });
  }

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
          closeDraft();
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
    // In Comment mode links and images must not start a drag, so their text can be selected.
    var noDrag = document.getElementById('tc-nodrag');
    if (mode === 'comment' && !noDrag) {
      noDrag = document.createElement('style');
      noDrag.id = 'tc-nodrag';
      noDrag.textContent = 'a,img,[draggable="true"]{-webkit-user-drag:none!important}';
      (document.head || document.documentElement).appendChild(noDrag);
    } else if (mode !== 'comment' && noDrag) noDrag.remove();
  }

  function isOurs(e) { return e.target === host || (e.composedPath && e.composedPath().indexOf(host) !== -1); }

  function selectedText() {
    var sel = window.getSelection && window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    var t = String(sel.toString()).replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    return t ? { text: t.slice(0, 5000), range: sel.getRangeAt(0) } : null;
  }
  function block(e) {
    // Presses inside our UI never reach the site: focus traps would cancel them (no focus, no typing).
    if (isOurs(e)) {
      if (e.type === 'mousedown' || e.type === 'pointerdown' || e.type === 'touchstart') e.stopImmediatePropagation();
      return;
    }
    if (mode !== 'comment') return;
    // Let the browser start a text selection, but keep the site's own handlers out of it.
    if (e.type === 'mousedown' || e.type === 'pointerdown') {
      if (e.type === 'mousedown') {
        // A press outside an open popup only closes it; it never starts the next comment.
        // (Presses on the page's own scrollbar don't count.)
        ignoreClick = !!draft && e.clientX < document.documentElement.clientWidth;
        if (ignoreClick) closeDraft();
      }
      if (e.button !== 0) e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (e.type === 'mouseup') {
      e.stopImmediatePropagation();
      if (ignoreClick) { try { window.getSelection().removeAllRanges(); } catch (err) {} return; }
      var sel = selectedText();
      if (sel && !draft) { ignoreClick = true; startTextDraft(sel); }
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  // Sites with focus traps (cookie banners, modals) would pull focus out of our comment box.
  ['focusin', 'focusout', 'focus', 'blur'].forEach(function (t) {
    window.addEventListener(t, function (e) { if (isOurs(e)) e.stopImmediatePropagation(); }, true);
  });
  ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick', 'auxclick', 'contextmenu', 'submit', 'touchstart', 'touchend', 'dragstart']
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
      if (ignoreClick) { ignoreClick = false; return; }
      if (draft) { closeDraft(); return; }
      startDraft(e.clientX, e.clientY);
      return;
    }
    handleLink(e);
  }, true);

  function startTextDraft(sel) {
    var rects = sel.range.getClientRects();
    var last = rects.length ? rects[rects.length - 1] : sel.range.getBoundingClientRect();
    var node = sel.range.commonAncestorContainer;
    var el = node.nodeType === 1 ? node : node.parentElement;
    textChange = { original: sel.text };
    startDraft(Math.min(window.innerWidth - 4, last.right), last.top + 2, el || document.body, Array.prototype.slice.call(rects));
  }

  function setTextMode(on) {
    tcBox.hidden = !on;
    cardLabel.textContent = on ? 'Suggest a text change' : 'New comment';
    textarea.placeholder = on ? 'Why the change? (optional)' : 'Leave your feedback…';
    textarea.style.minHeight = on ? '46px' : '';
    if (on) { origBox.textContent = textChange.original; sugArea.value = textChange.original; }
  }

  function startDraft(cx, cy, forcedEl, lineRects) {
    if (!forcedEl) textChange = null;
    var el = forcedEl || document.elementFromPoint(cx, cy) || document.body;
    var r = el.getBoundingClientRect();
    var mark = markFor(el, cx, cy, lineRects);
    draft = {
      page_path: pagePath(),
      selector: selectorFor(el),
      x_pct: r.width ? Math.min(1, Math.max(0, (cx - r.left) / r.width)) : 0,
      y_pct: r.height ? Math.min(1, Math.max(0, (cy - r.top) / r.height)) : 0,
      doc_x: cx + window.scrollX,
      doc_y: cy + window.scrollY,
      viewport_w: window.innerWidth,
      viewport_h: window.innerHeight,
      focus: focusOf(mark),
    };
    hl.style.display = 'none';
    draftEl.style.display = 'block';
    setTextMode(!!textChange);
    restoreKept();
    card.hidden = false;
    errBox.hidden = true;
    renderMeta();
    tick(true);
    if (textChange) { sugArea.focus(); sugArea.setSelectionRange(sugArea.value.length, sugArea.value.length); }
    else { textarea.focus(); textarea.setSelectionRange(textarea.value.length, textarea.value.length); }
    // Wait a frame so the hover outline is gone, then grab the screenshot in the background.
    shot = new Promise(function (res) { requestAnimationFrame(function () { res(capture(mark)); }); });
    post({ type: 'tc:drafting', drafting: true });
  }

  /** Close without posting, keeping what was typed for the next popup on this page. */
  function closeDraft() {
    if (!draft || sending) return;
    var sug = textChange && sugArea.value !== textChange.original ? { original: textChange.original, text: sugArea.value } : (kept && kept.sug) || null;
    var k = { note: textarea.value, sug: sug, files: files, isPrivate: isPrivate, picked: picked };
    files = []; // moved, so clearing the popup doesn't throw their previews away
    clearDraft();
    kept = k.note.trim() || k.sug || k.files.length || k.isPrivate || k.picked.length ? k : null;
  }
  function restoreKept() {
    if (!kept) return;
    textarea.value = kept.note;
    isPrivate = kept.isPrivate;
    picked = kept.picked;
    files = kept.files;
    renderFiles();
    // A reworded text only fits the text it was written for.
    if (textChange && kept.sug && kept.sug.original === textChange.original) { sugArea.value = kept.sug.text; kept = null; }
    else kept = kept.sug ? { note: '', sug: kept.sug, files: [], isPrivate: false, picked: [] } : null;
  }

  function clearDraft() {
    draft = null;
    sending = false;
    postBtn.disabled = false;
    postBtn.textContent = 'Post comment';
    isPrivate = false;
    picked = [];
    showLabels(false);
    textarea.value = '';
    sugArea.value = '';
    textChange = null;
    hideMentions();
    try { window.getSelection().removeAllRanges(); } catch (e) {}
    clearFiles();
    shot = null;
    draftEl.style.display = 'none';
    card.hidden = true;
    post({ type: 'tc:drafting', drafting: false });
  }

  function submit() {
    var body = textarea.value.trim();
    if (!draft || sending) return;
    var change = null;
    if (textChange) {
      var sug = sugArea.value.replace(/\s+$/, '').replace(/^\s+/, '');
      if (sug === textChange.original) { showErr('Edit the text in “Your suggestion” first.'); sugArea.focus(); return; }
      change = { original: textChange.original, suggested: sug };
    } else if (!body) { textarea.focus(); return; }
    sending = true;
    postBtn.disabled = true;
    postBtn.textContent = 'Posting…';
    errBox.hidden = true;
    post({ type: 'tc:submit', anchor: draft, body: body, textChange: change, files: files.map(function (f) { return f.file; }), visibility: isPrivate ? 'private' : 'public', labels: picked });
  }

  card.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('[data-a]');
    if (!a) return;
    if (a.dataset.a === 'cancel') clearDraft();
    if (a.dataset.a === 'labels') showLabels(labelBox.hidden);
    if (a.dataset.a === 'attach') fileInput.click();
    if (a.dataset.a === 'post') submit();
  });
  function onKey(e) {
    e.stopPropagation();
    if (mentionKey(e)) return;
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); }
    if (e.key === 'Escape') closeDraft();
  }
  textarea.addEventListener('keydown', onKey);
  sugArea.addEventListener('keydown', function (e) {
    e.stopPropagation();
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); }
    if (e.key === 'Escape') closeDraft();
  });

  // ---------- @mention autocomplete in the note ----------
  var mItems = [], mIndex = 0, mStart = -1;
  function hideMentions() { mentionList.hidden = true; mItems = []; mStart = -1; }
  function mentionQuery() {
    var pos = textarea.selectionStart, before = textarea.value.slice(0, pos);
    var m = /(^|\s)@([^@\n]{0,30})$/.exec(before);
    return m ? { start: pos - m[2].length - 1, q: m[2].toLowerCase() } : null;
  }
  function renderMentions() {
    var mq = mentionQuery();
    if (!mq || !people.length) return hideMentions();
    mItems = people.filter(function (n) { return n.toLowerCase().indexOf(mq.q) === 0 || n.toLowerCase().indexOf(' ' + mq.q) > 0; }).slice(0, 6);
    if (!mItems.length || (mItems.length === 1 && mItems[0].toLowerCase() === mq.q)) return hideMentions();
    mStart = mq.start;
    mIndex = Math.min(mIndex, mItems.length - 1);
    mentionList.textContent = '';
    mItems.forEach(function (n, i) {
      var b = document.createElement('button');
      b.type = 'button'; b.textContent = '@' + n; b.className = i === mIndex ? 'on' : '';
      b.addEventListener('click', function (ev) { ev.preventDefault(); pickMention(i); });
      mentionList.appendChild(b);
    });
    mentionList.style.top = (textarea.offsetTop + textarea.offsetHeight + 4) + 'px';
    mentionList.hidden = false;
  }
  function pickMention(i) {
    var name = mItems[i];
    if (!name || mStart < 0) return;
    var pos = textarea.selectionStart;
    textarea.value = textarea.value.slice(0, mStart) + '@' + name + ' ' + textarea.value.slice(pos);
    var caret = mStart + name.length + 2;
    textarea.setSelectionRange(caret, caret);
    hideMentions();
    textarea.focus();
  }
  function mentionKey(e) {
    if (mentionList.hidden) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      mIndex = (mIndex + (e.key === 'ArrowDown' ? 1 : -1) + mItems.length) % mItems.length;
      renderMentions();
      return true;
    }
    if ((e.key === 'Enter' && !e.ctrlKey && !e.metaKey) || e.key === 'Tab') { e.preventDefault(); pickMention(mIndex); return true; }
    if (e.key === 'Escape') { e.preventDefault(); hideMentions(); return true; }
    return false;
  }
  textarea.addEventListener('input', function () { mIndex = 0; renderMentions(); });
  // (blur never reaches us — it's shielded from the site above — so close the list on other clicks)
  card.addEventListener('click', function (e) { if (e.target !== textarea && !mentionList.contains(e.target)) hideMentions(); });

  // Keyboard shortcuts are handled by the review UI; forward them when the page has focus.
  window.addEventListener('keydown', function (e) {
    var t = e.target;
    if (isOurs(e) || (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))) return;
    if (e.key === 'Escape' && draft) { closeDraft(); return; }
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
      case 'tc:people': people = Array.isArray(d.names) ? d.names.filter(function (n) { return typeof n === 'string'; }).slice(0, 200) : []; break;
      case 'tc:pins': pins = d.pins || []; activeId = d.activeId || null; renderPins(); break;
      case 'tc:active': activeId = d.id || null; tick(true); break;
      case 'tc:focus': focusPin(d.id); break;
      case 'tc:draft-done':
        var pending = shot;
        clearDraft();
        if (d.threadId && pending) pending.then(function (s) { return s && annotate(s, d.number); }).then(function (s) {
          if (s) post({ type: 'tc:screenshot', threadId: d.threadId, blob: s.blob, w: s.w, h: s.h });
        }).catch(function () { /* a missing screenshot is not worth an error */ });
        break;
      case 'tc:draft-close': closeDraft(); break;
      case 'tc:composer':
        team = !!d.team;
        allLabels = Array.isArray(d.labels) ? d.labels.filter(function (l) { return l && typeof l.name === 'string'; }) : [];
        renderMeta();
        break;
      case 'tc:draft-error':
        sending = false; postBtn.disabled = false; postBtn.textContent = 'Post comment';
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
