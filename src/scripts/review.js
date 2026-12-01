// Review workspace: drives the proxied site iframe (via postMessage to /overlay.js)
// and the comment sidebar.
import { api, esc, timeAgo, toast, copyText, initials } from './ui.js';

const cfg = JSON.parse(document.getElementById('tc-config').textContent);
const isTeam = cfg.role === 'team';
const PROXY = `/p/${cfg.canvasId}`;

const $ = (id) => document.getElementById(id);
const frame = $('site-frame');
const frameWrap = $('frame-wrap');
const loading = $('frame-loading');
const list = $('thread-list');
const detail = $('thread-detail');
const pathLabel = $('rv-path');
const modeHint = $('mode-hint');
const sidebar = $('sidebar');

const state = {
  threads: [],
  path: normPath(new URL(cfg.url).pathname),
  mode: 'comment',
  bp: 'desktop',
  filter: 'open',
  scope: 'page',
  activeId: null,
  detailId: null,
  pendingFocus: null,
  ready: false,
};

function normPath(p) {
  let s = (p || '/').split('#')[0].split('?')[0];
  if (!s.startsWith('/')) s = '/' + s;
  if (s.length > 1) s = s.replace(/\/+$/, '');
  return s || '/';
}

// ---------- API ----------
const call = (path, opts = {}) => api(path, { ...opts, shareToken: cfg.shareToken });

async function loadThreads() {
  const { threads } = await call(`/api/canvases/${cfg.canvasId}/threads`);
  state.threads = threads;
  renderAll();
}

function upsert(thread) {
  const i = state.threads.findIndex((t) => t.id === thread.id);
  if (i === -1) state.threads.push(thread);
  else state.threads[i] = thread;
  state.threads.sort((a, b) => a.number - b.number);
}

// ---------- guest identity ----------
const GUEST_KEY = 'tc_guest';
function getGuest() {
  try { return JSON.parse(localStorage.getItem(GUEST_KEY)) || null; } catch { return null; }
}
function askGuest() {
  const existing = getGuest();
  if (existing?.name) return Promise.resolve(existing);
  const dialog = $('guest-dialog');
  const form = $('guest-form');
  return new Promise((resolve) => {
    const done = (value) => {
      form.removeEventListener('submit', onSubmit);
      dialog.removeEventListener('close', onClose);
      if (dialog.open) dialog.close();
      resolve(value);
    };
    const onSubmit = (e) => {
      e.preventDefault();
      const name = form.name.value.trim();
      if (!name) { $('guest-error').textContent = 'Please add your name'; return; }
      const guest = { name, email: form.email.value.trim() };
      try { localStorage.setItem(GUEST_KEY, JSON.stringify(guest)); } catch { /* private mode */ }
      done(guest);
    };
    const onClose = () => done(null);
    form.addEventListener('submit', onSubmit);
    dialog.addEventListener('close', onClose);
    $('guest-error').textContent = '';
    dialog.showModal();
    form.name.focus();
  });
}
async function authorFields() {
  if (isTeam) return {};
  const g = await askGuest();
  if (!g) return null;
  return { author_name: g.name, author_email: g.email || '' };
}

// ---------- iframe bridge ----------
function toFrame(msg) {
  // Isolated mode: target the proxy origin exactly. Sandbox mode: the frame's origin is
  // opaque ("null"), so '*' is the only valid target.
  frame.contentWindow?.postMessage(msg, cfg.isolated ? cfg.proxyOrigin : '*');
}

function pinsForPage() {
  return state.threads
    .filter((t) => t.page_path === state.path && (t.status === 'open' || state.filter === 'resolved' || t.id === state.activeId))
    .map((t) => ({
      id: t.id, number: t.number, status: t.status,
      selector: t.selector, x_pct: t.x_pct, y_pct: t.y_pct, doc_x: t.doc_x, doc_y: t.doc_y,
    }));
}
function syncPins() {
  if (state.ready) toFrame({ type: 'tc:pins', pins: pinsForPage(), activeId: state.activeId });
}

window.addEventListener('message', async (e) => {
  if (e.source !== frame.contentWindow) return;
  if (cfg.isolated && e.origin !== cfg.proxyOrigin) return;
  const d = e.data || {};
  switch (d.type) {
    case 'tc:ready': {
      state.ready = true;
      state.path = normPath(d.path);
      pathLabel.textContent = state.path === '/' ? new URL(cfg.url).hostname : state.path;
      pathLabel.title = d.title || '';
      loading.hidden = true;
      toFrame({ type: 'tc:mode', mode: state.mode });
      syncPins();
      renderList();
      if (state.pendingFocus) {
        const id = state.pendingFocus;
        state.pendingFocus = null;
        setTimeout(() => toFrame({ type: 'tc:focus', id }), 400);
      }
      break;
    }
    case 'tc:pin-click':
      openThread(d.id, { fromPin: true });
      break;
    case 'tc:submit':
      createThread(d.anchor, d.body);
      break;
    case 'tc:key':
      if (d.key === 'c' || d.key === 'C') setMode(state.mode === 'comment' ? 'browse' : 'comment');
      if (d.key === 'Escape') closeDetail();
      break;
  }
});

function loadFrame(path) {
  state.ready = false;
  loading.hidden = false;
  loading.classList.remove('slow');
  clearTimeout(loadFrame.t);
  loadFrame.t = setTimeout(() => loading.classList.add('slow'), 12000);
  frame.src = cfg.proxyOrigin + PROXY + path;
}
frame.addEventListener('load', () => {
  // If the page has no overlay (error page, off-site), don't leave the spinner up.
  setTimeout(() => { if (!state.ready) loading.hidden = true; }, 1500);
});

// ---------- creating ----------
async function createThread(anchor, body) {
  if (cfg.archived) {
    toFrame({ type: 'tc:draft-error', message: 'This canvas is archived.' });
    return;
  }
  const author = await authorFields();
  if (!author) {
    toFrame({ type: 'tc:draft-error', message: 'Add your name to post a comment.' });
    return;
  }
  try {
    const { thread } = await call(`/api/canvases/${cfg.canvasId}/threads`, {
      method: 'POST',
      body: { anchor, body, breakpoint: state.bp, ...author },
    });
    upsert(thread);
    toFrame({ type: 'tc:draft-done' });
    state.filter = 'open';
    state.activeId = thread.id;
    renderAll();
    list.querySelector(`[data-id="${CSS.escape(thread.id)}"]`)?.scrollIntoView({ block: 'nearest' });
    toast(`Comment #${thread.number} posted`);
  } catch (err) {
    toFrame({ type: 'tc:draft-error', message: err.message });
  }
}

// ---------- list ----------
function visibleThreads() {
  return state.threads.filter((t) => t.status === state.filter && (state.scope === 'all' || t.page_path === state.path));
}

const BP_ICON = { desktop: 'Desktop', tablet: 'Tablet', mobile: 'Mobile' };

function renderList() {
  const open = state.threads.filter((t) => t.status === 'open');
  const scoped = (arr) => (state.scope === 'all' ? arr : arr.filter((t) => t.page_path === state.path));
  $('open-count').textContent = scoped(open).length;
  $('resolved-count').textContent = scoped(state.threads.filter((t) => t.status === 'resolved')).length;
  $('count-badge').textContent = open.length;
  document.querySelectorAll('.sb-tab').forEach((b) => b.classList.toggle('active', b.dataset.filter === state.filter));

  const items = visibleThreads();
  if (!items.length) {
    list.innerHTML = state.filter === 'open'
      ? `<div class="sb-empty"><strong>No open comments${state.scope === 'page' ? ' on this page' : ''}</strong>
         <span>${state.mode === 'comment' ? 'Click anywhere on the site to add one.' : 'Switch to Comment mode (C) and click anywhere on the site.'}</span></div>`
      : `<div class="sb-empty"><strong>Nothing resolved yet</strong><span>Resolved comments show up here.</span></div>`;
    return;
  }
  list.innerHTML = items.map((t) => {
    const first = t.comments[0] || {};
    const replies = t.comments.length - 1;
    return `<button class="th-item ${t.status} ${t.id === state.activeId ? 'active' : ''}" data-id="${esc(t.id)}" type="button">
      <span class="th-num">${t.number}</span>
      <span class="th-main">
        <span class="th-meta"><b>${esc(first.author_name || 'Unknown')}</b>${first.is_guest ? '<span class="guest-tag">Client</span>' : ''}<span>${timeAgo(first.created_at)}</span></span>
        <span class="th-body">${esc(first.body || '')}</span>
        <span class="th-sub">
          <span title="${esc(t.breakpoint || 'desktop')}">${BP_ICON[t.breakpoint] || BP_ICON.desktop}</span>
          ${replies > 0 ? `<span>${replies} repl${replies === 1 ? 'y' : 'ies'}</span>` : ''}
          ${state.scope === 'all' || t.page_path !== state.path ? `<span class="mono">${esc(t.page_path)}</span>` : ''}
        </span>
      </span>
    </button>`;
  }).join('');
}

list.addEventListener('click', (e) => {
  const item = e.target.closest('.th-item');
  if (item) openThread(item.dataset.id);
});

// ---------- detail ----------
function openThread(id, { fromPin = false } = {}) {
  const t = state.threads.find((x) => x.id === id);
  if (!t) return;
  state.activeId = id;
  state.detailId = id;
  if (t.status !== state.filter) state.filter = t.status;
  sidebar.classList.add('open');

  if (t.breakpoint && t.breakpoint !== state.bp && !fromPin && window.innerWidth > 860) setBreakpoint(t.breakpoint);

  if (t.page_path !== state.path) {
    state.pendingFocus = id;
    loadFrame(t.page_path);
  } else if (!fromPin) {
    toFrame({ type: 'tc:focus', id });
  }
  toFrame({ type: 'tc:active', id });
  syncPins();
  renderList();
  renderDetail(true);
}

function closeDetail() {
  state.detailId = null;
  state.activeId = null;
  detail.hidden = true;
  toFrame({ type: 'tc:active', id: null });
  syncPins();
  renderList();
}

function renderDetail(fresh = false) {
  const t = state.threads.find((x) => x.id === state.detailId);
  if (!t) { detail.hidden = true; return; }
  detail.hidden = false;

  if (fresh || !detail.querySelector('.dt-comments')) {
    detail.innerHTML = `
      <div class="dt-head">
        <button class="btn btn-ghost btn-sm" data-act="close" type="button" aria-label="Back">←</button>
        <span class="th-num">${t.number}</span>
        <span class="grow"><strong>Comment #${t.number}</strong><span class="mono">${esc(t.page_path)} · ${BP_ICON[t.breakpoint] || 'Desktop'}</span></span>
        ${isTeam ? `<button class="btn btn-sm ${t.status === 'open' ? 'btn-primary' : 'btn-outline'}" data-act="status" type="button">${t.status === 'open' ? '✓ Resolve' : 'Reopen'}</button>
        <button class="btn btn-ghost btn-sm" data-act="delete" type="button" title="Delete thread">Delete</button>` : ''}
      </div>
      <div class="dt-comments"></div>
      <form class="dt-reply">
        <textarea class="textarea" name="body" placeholder="Reply…" maxlength="5000" required></textarea>
        <div class="dt-reply-row"><span class="hint">Ctrl + Enter to send</span><button class="btn btn-primary btn-sm" type="submit">Reply</button></div>
      </form>`;
  }
  const head = detail.querySelector('[data-act="status"]');
  if (head) {
    head.textContent = t.status === 'open' ? '✓ Resolve' : 'Reopen';
    head.className = `btn btn-sm ${t.status === 'open' ? 'btn-primary' : 'btn-outline'}`;
  }
  detail.querySelector('.dt-comments').innerHTML = t.comments.map((c) => `
    <div class="cm ${c.is_guest ? 'guest' : ''}">
      <span class="cm-av">${esc(initials(c.author_name))}</span>
      <div>
        <div class="cm-head"><b>${esc(c.author_name)}</b>${c.is_guest ? '<span class="guest-tag">Client</span>' : ''}<time datetime="${new Date(c.created_at).toISOString()}" title="${new Date(c.created_at).toLocaleString()}">${timeAgo(c.created_at)}</time>
          ${isTeam ? `<button class="cm-del" data-del="${esc(c.id)}" type="button">Delete</button>` : ''}</div>
        <div class="cm-body">${esc(c.body)}</div>
      </div>
    </div>`).join('');
}

detail.addEventListener('click', async (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  const del = e.target.closest('[data-del]')?.dataset.del;
  const t = state.threads.find((x) => x.id === state.detailId);
  if (!t) return;
  try {
    if (act === 'close') closeDetail();
    if (act === 'status') {
      const status = t.status === 'open' ? 'resolved' : 'open';
      const { thread } = await call(`/api/threads/${t.id}`, { method: 'PATCH', body: { status } });
      upsert(thread);
      toast(status === 'resolved' ? `#${t.number} resolved` : `#${t.number} reopened`);
      if (status === 'resolved') { closeDetail(); } else { state.filter = 'open'; renderAll(); }
    }
    if (act === 'delete') {
      if (!confirm(`Delete comment #${t.number} and all its replies?`)) return;
      await call(`/api/threads/${t.id}`, { method: 'DELETE' });
      state.threads = state.threads.filter((x) => x.id !== t.id);
      closeDetail();
      toast('Thread deleted');
    }
    if (del) {
      if (!confirm('Delete this comment?')) return;
      const { thread } = await call(`/api/comments/${del}`, { method: 'DELETE' });
      if (thread) { upsert(thread); renderAll(); }
      else { state.threads = state.threads.filter((x) => x.id !== t.id); closeDetail(); }
    }
  } catch (err) { toast(err.message, true); }
});

detail.addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const body = form.body.value.trim();
  if (!body) return;
  const author = await authorFields();
  if (!author) return;
  const btn = form.querySelector('[type=submit]');
  btn.disabled = true;
  try {
    const { thread } = await call(`/api/threads/${state.detailId}/comments`, { method: 'POST', body: { body, ...author } });
    upsert(thread);
    form.body.value = '';
    renderAll();
    const box = detail.querySelector('.dt-comments');
    box.scrollTop = box.scrollHeight;
  } catch (err) { toast(err.message, true); }
  btn.disabled = false;
});
detail.addEventListener('keydown', (e) => {
  if (e.target.name === 'body' && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    e.target.form.requestSubmit();
  }
});

function renderAll() {
  renderList();
  if (state.detailId) renderDetail();
  syncPins();
}

// ---------- toolbar ----------
function setMode(mode) {
  state.mode = mode;
  document.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  frameWrap.classList.toggle('commenting', mode === 'comment');
  modeHint.classList.toggle('fade', mode !== 'comment');
  if (mode !== 'comment') toFrame({ type: 'tc:draft-cancel' });
  toFrame({ type: 'tc:mode', mode });
  renderList();
}
document.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));

function setBreakpoint(bp) {
  state.bp = bp;
  frameWrap.dataset.bp = bp;
  document.querySelectorAll('[data-bp]').forEach((b) => b.classList.toggle('active', b.dataset.bp === bp));
}
document.querySelectorAll('button[data-bp]').forEach((b) => b.addEventListener('click', () => setBreakpoint(b.dataset.bp)));

document.querySelectorAll('.sb-tab').forEach((b) => b.addEventListener('click', () => {
  state.filter = b.dataset.filter;
  closeDetail();
}));
$('scope').addEventListener('change', (e) => { state.scope = e.target.value; renderList(); });
$('reload-btn').addEventListener('click', () => toFrame({ type: 'tc:reload' }));
$('sidebar-toggle').addEventListener('click', () => sidebar.classList.toggle('open'));

document.addEventListener('keydown', (e) => {
  const t = e.target;
  if (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
  if (document.querySelector('dialog[open]')) return;
  if (e.key === 'c' || e.key === 'C') setMode(state.mode === 'comment' ? 'browse' : 'comment');
  if (e.key === 'b' || e.key === 'B') setMode('browse');
  if (e.key === 'Escape' && state.detailId) closeDetail();
});

document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));

// ---------- share (team) ----------
if (isTeam) {
  const dlg = $('share-dialog');
  const urlInput = $('share-url');
  const enabled = $('share-enabled');
  const update = () => {
    urlInput.value = cfg.shareUrl;
    enabled.checked = cfg.shareEnabled;
    urlInput.disabled = !cfg.shareEnabled;
  };
  $('share-btn').addEventListener('click', () => { update(); dlg.showModal(); });
  $('copy-share').addEventListener('click', async () => {
    if (!cfg.shareEnabled) return toast('Turn on link sharing first', true);
    await copyText(cfg.shareUrl);
    toast('Client link copied');
  });
  enabled.addEventListener('change', async () => {
    try {
      await call(`/api/canvases/${cfg.canvasId}`, { method: 'PATCH', body: { share_enabled: enabled.checked } });
      cfg.shareEnabled = enabled.checked;
      update();
      toast(cfg.shareEnabled ? 'Link sharing on' : 'Link sharing off');
    } catch (err) { toast(err.message, true); enabled.checked = cfg.shareEnabled; }
  });
  $('regen-share').addEventListener('click', async () => {
    if (!confirm('Reset the link? The old link will stop working for anyone who has it.')) return;
    try {
      const { canvas } = await call(`/api/canvases/${cfg.canvasId}`, { method: 'PATCH', body: { regenerate_share: true } });
      cfg.shareUrl = `${location.origin}/s/${canvas.share_token}`;
      update();
      toast('New link created');
    } catch (err) { toast(err.message, true); }
  });
}

// ---------- boot ----------
setMode('comment');
setTimeout(() => modeHint.classList.add('fade'), 5000);
loadFrame(cfg.startPath || '/');
loadThreads().catch((err) => toast(err.message, true));

// Light polling keeps everyone in sync without websockets.
setInterval(() => {
  if (document.hidden) return;
  loadThreads().catch(() => {});
}, 20000);
