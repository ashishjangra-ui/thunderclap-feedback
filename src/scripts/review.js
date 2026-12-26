// Review workspace: drives the proxied site iframe (via postMessage to overlay.js)
// and the comment sidebar (search, status chips, sort, filters, bulk selection, detail).
import { api, esc, timeAgo, toast, copyText, initials } from './ui.js';
import { clientInfo } from './client-info.js';

const cfg = JSON.parse(document.getElementById('tc-config').textContent);
const isTeam = cfg.role === 'team';
const PROXY = `/p/${cfg.canvasId}`;

const $ = (id) => document.getElementById(id);
const frame = $('site-frame');
const frameWrap = $('frame-wrap');
const loading = $('frame-loading');
const list = $('thread-list');
const detail = $('thread-detail');
const modeHint = $('mode-hint');
const sidebar = $('sidebar');
const filterPanel = $('filter-panel');

const STATUS = {
  open: 'Active',
  in_progress: 'In Progress',
  client_input: 'Client input',
  in_review: 'In Review',
  resolved: 'Resolved',
};
const STATUS_KEYS = Object.keys(STATUS);
const PRIORITY = { high: 'High', medium: 'Medium', low: 'Low' };
const PRIORITY_KEYS = Object.keys(PRIORITY);
const SORTS = { newest: 'Newest first', oldest: 'Oldest first', priority: 'By priority', number: 'By number' };
const BP_LABEL = { desktop: 'Desktop', tablet: 'Tablet', mobile: 'Mobile' };
const EMPTY_FILTERS = {
  unread: false, read: false, private: false, public: false, team: false, client: false,
  by: '', mention: '', assignee: '', time: '', from: '', to: '', label: '', page: '', device: '', priority: '',
};

// View preferences survive reloads (per canvas, per browser).
const PREF_KEY = `tc_view_${cfg.canvasId}`;
function loadPrefs() {
  try { return JSON.parse(localStorage.getItem(PREF_KEY)) || {}; } catch { return {}; }
}
const prefs = loadPrefs();
// Views saved before "Client input" existed would silently hide those comments.
if (Array.isArray(prefs.statuses) && prefs.statuses.length && !prefs.v) prefs.statuses.push('client_input');

const state = {
  threads: [],
  team: [],
  labels: [],
  path: normPath(new URL(cfg.url).pathname),
  title: '',
  mode: 'comment',
  bp: 'desktop',
  width: null,          // chosen site width in px; null = fit to screen
  statuses: new Set(Array.isArray(prefs.statuses) ? prefs.statuses.filter((s) => STATUS[s]) : ['open', 'in_progress', 'client_input', 'in_review']),
  sort: SORTS[prefs.sort] ? prefs.sort : 'newest',
  pageOnly: !!prefs.pageOnly,
  search: '',
  filters: { ...EMPTY_FILTERS },
  groups: new Map(),    // page → open/closed, once someone has clicked that group
  navPath: null,        // page order used by next/previous while a comment is open
  editing: null,        // id of the comment being edited
  drafting: false,      // the new-comment popup is open on the site
  selecting: false,
  selected: new Set(),
  lastClicked: null,
  activeId: null,
  detailId: null,
  pendingFocus: null,
  ready: false,
};

function savePrefs() {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify({ v: 2, statuses: [...state.statuses], sort: state.sort, pageOnly: state.pageOnly }));
  } catch { /* private mode */ }
}

function normPath(p) {
  let s = (p || '/').split('#')[0].split('?')[0];
  if (!s.startsWith('/')) s = '/' + s;
  if (s.length > 1) s = s.replace(/\/+$/, '');
  return s || '/';
}
const pageName = (p) => (p === '/' ? 'Home page' : p);

// ---------- API ----------
const call = (path, opts = {}) => api(path, { ...opts, shareToken: cfg.shareToken });

// ---------- files (screenshots + attachments, stored in R2) ----------
const OK_TYPES = /^(image\/(png|jpeg|gif|webp)|application\/pdf)$/;
const MAX_BYTES = 10 * 1024 * 1024;
const isImage = (f) => /^image\//.test(f.mime);
// <img> can't send the share-token header, so guests pass it in the URL.
const fileUrl = (f) => `/api/files/${encodeURIComponent(f.id)}${cfg.shareToken ? `?s=${encodeURIComponent(cfg.shareToken)}` : ''}`;
const fmtSize = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

async function uploadFile(threadId, file, { kind = 'file', commentId, w, h } = {}) {
  const q = new URLSearchParams({ kind });
  if (commentId) q.set('comment_id', commentId);
  if (w) q.set('w', String(w));
  if (h) q.set('h', String(h));
  const headers = { 'content-type': file.type, 'x-file-name': encodeURIComponent(file.name || kind) };
  if (cfg.shareToken) headers['x-share-token'] = cfg.shareToken;
  const res = await fetch(`/api/threads/${encodeURIComponent(threadId)}/files?${q}`, {
    method: 'POST', headers, body: file, credentials: 'same-origin',
  });
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw new Error(data.error || `Upload failed (${res.status})`);
  return data.thread;
}

/** Upload several attachments to one comment; returns the latest thread (or null). */
async function uploadAll(threadId, commentId, files) {
  let latest = null;
  for (const f of files) {
    try { latest = await uploadFile(threadId, f, { commentId }); }
    catch (err) { toast(`${f.name || 'File'}: ${err.message}`, true); }
  }
  return latest;
}

async function loadThreads() {
  const { threads, labels } = await call(`/api/canvases/${cfg.canvasId}/threads`);
  state.threads = threads;
  if (labels) state.labels = labels;
  if (state.ready) { toFrame({ type: 'tc:people', names: mentionNames() }); syncComposer(); }
  renderAll();
}
async function loadTeam() {
  if (!isTeam) return;
  const { team } = await call('/api/team');
  state.team = team;
  renderFilterOptions();
  if (state.ready) toFrame({ type: 'tc:people', names: mentionNames() });
}

function upsert(thread) {
  const i = state.threads.findIndex((t) => t.id === thread.id);
  if (i === -1) state.threads.push(thread);
  else state.threads[i] = thread;
}

// ---------- derived thread facts ----------
const firstOf = (t) => t.comments[0] || {};
const lastActivity = (t) => t.comments.reduce((m, c) => Math.max(m, c.created_at), t.created_at);
const isUnread = (t) => isTeam && (t.read_at || 0) < lastActivity(t);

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
  // Pins follow the sidebar's filters (ignoring "current page only"), plus the open thread.
  const shown = new Set(filtered({ ignorePageOnly: true }).map((t) => t.id));
  return state.threads
    .filter((t) => t.page_path === state.path && (shown.has(t.id) || t.id === state.activeId))
    .map((t) => ({
      id: t.id, number: t.number, status: t.status,
      selector: t.selector, x_pct: t.x_pct, y_pct: t.y_pct, doc_x: t.doc_x, doc_y: t.doc_y,
    }));
}
/** Labels and private/public are team tools, so the popup only offers them to the team. */
function syncComposer() {
  toFrame({ type: 'tc:composer', team: isTeam, labels: isTeam ? state.labels : [] });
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
      state.title = d.title || '';
      loading.hidden = true;
      toFrame({ type: 'tc:mode', mode: state.mode });
      state.drafting = false;
      toFrame({ type: 'tc:people', names: mentionNames() });
      syncComposer();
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
      createThread(d.anchor, d.body, Array.isArray(d.files) ? d.files : [], d.textChange || null, { visibility: d.visibility, labels: d.labels });
      break;
    case 'tc:drafting':
      state.drafting = !!d.drafting;
      if (d.drafting) closeMenus();
      break;
    case 'tc:screenshot':
      if (d.threadId && d.blob instanceof Blob) {
        const shotFile = new File([d.blob], 'screenshot', { type: d.blob.type });
        uploadFile(d.threadId, shotFile, { kind: 'screenshot', w: d.w, h: d.h })
          .then((t) => { if (t) { upsert(t); renderAll(); } })
          .catch(() => { /* a missing screenshot is not worth an error */ });
      }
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
async function createThread(anchor, body, files = [], textChange = null, { visibility, labels } = {}) {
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
    const client = { ...(await clientInfo()), page_title: state.title };
    const { thread } = await call(`/api/canvases/${cfg.canvasId}/threads`, {
      method: 'POST',
      body: { anchor, body, client, breakpoint: state.bp, ...author, ...(textChange ? { text_change: textChange } : {}), ...(isTeam ? { visibility, labels } : {}) },
    });
    upsert(thread);
    state.groups.delete(thread.page_path); // make sure the new comment is in view
    for (const l of thread.labels) if (!state.labels.some((x) => x.name.toLowerCase() === l.toLowerCase())) state.labels.push({ name: l, color: 'gray' });
    syncComposer();
    toFrame({ type: 'tc:draft-done', threadId: thread.id, number: thread.number });
    if (!state.statuses.has('open')) { state.statuses.add('open'); savePrefs(); }
    state.activeId = thread.id;
    renderAll();
    list.querySelector(`[data-id="${CSS.escape(thread.id)}"]`)?.scrollIntoView({ block: 'nearest' });
    toast(textChange ? `Text change #${thread.number} suggested` : `Comment #${thread.number} posted`);
    if (files.length) {
      const latest = await uploadAll(thread.id, thread.comments[0]?.id, files);
      if (latest) { upsert(latest); renderAll(); }
    }
  } catch (err) {
    toFrame({ type: 'tc:draft-error', message: err.message });
  }
}

// ---------- filtering ----------
const DAY = 86400000;
function timeWindow(f) {
  const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0);
  if (f.time === 'today') return [startOfToday.getTime(), Infinity];
  if (f.time === '7d') return [Date.now() - 7 * DAY, Infinity];
  if (f.time === '30d') return [Date.now() - 30 * DAY, Infinity];
  if (f.time === 'custom') {
    const from = f.from ? new Date(f.from + 'T00:00:00').getTime() : -Infinity;
    const to = f.to ? new Date(f.to + 'T23:59:59.999').getTime() : Infinity;
    return [from, to];
  }
  return null;
}

/** Everything the list shows, except status (used for the chip counts too). */
function baseFilter(t, { ignorePageOnly = false } = {}) {
  const f = state.filters;
  if (state.pageOnly && !ignorePageOnly && t.page_path !== state.path) return false;
  if (state.search) {
    const q = state.search;
    const hay = `#${t.number} ${t.page_path} ${t.labels.join(' ')} ${t.original_text || ''} ${t.suggested_text || ''} ${t.comments.map((c) => `${c.author_name} ${c.body}`).join(' ')}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  if (f.unread !== f.read) { if (f.unread !== isUnread(t)) return false; }
  if (f.private !== f.public) { if ((t.visibility === 'private') !== f.private) return false; }
  if (f.team !== f.client) { if (!!firstOf(t).is_guest !== f.client) return false; }
  if (f.by && firstOf(t).author_name !== f.by) return false;
  if (f.mention) {
    const tag = '@' + f.mention.toLowerCase();
    if (!t.comments.some((c) => c.body.toLowerCase().includes(tag))) return false;
  }
  if (f.assignee) {
    if (f.assignee === '__none') { if (t.assignee_id) return false; }
    else if (f.assignee === '__me') { if (t.assignee_id !== cfg.user?.id) return false; }
    else if (t.assignee_id !== f.assignee) return false;
  }
  const win = timeWindow(f);
  if (win && (t.created_at < win[0] || t.created_at > win[1])) return false;
  if (f.label && !t.labels.includes(f.label)) return false;
  if (f.page && t.page_path !== f.page) return false;
  if (f.priority && (t.priority || '__none') !== f.priority) return false;
  if (f.device && (t.breakpoint || 'desktop') !== f.device) return false;
  return true;
}

const prioRank = (t) => (t.priority ? PRIORITY_KEYS.indexOf(t.priority) : PRIORITY_KEYS.length);
function sortThreads(arr) {
  const by = {
    newest: (a, b) => b.created_at - a.created_at,
    oldest: (a, b) => a.created_at - b.created_at,
    number: (a, b) => a.number - b.number,
    priority: (a, b) => prioRank(a) - prioRank(b) || b.created_at - a.created_at,
  }[state.sort];
  return arr.sort(by);
}

function filtered(opts) {
  return sortThreads(state.threads.filter((t) => state.statuses.has(t.status) && baseFilter(t, opts)));
}

function activeFilterCount() {
  const f = state.filters;
  let n = 0;
  if (f.unread || f.read) n++;
  if (f.private || f.public) n++;
  if (f.team || f.client) n++;
  for (const k of ['by', 'mention', 'assignee', 'time', 'label', 'page', 'device', 'priority']) if (f[k]) n++;
  return n;
}

// ---------- list ----------
// ---------- labels ----------
const LABEL_COLORS = ['blue', 'gray', 'lime', 'yellow', 'lilac', 'periwinkle', 'salmon', 'mint', 'cyan', 'peach', 'pink'];
const labelColor = (name) => (state.labels || []).find((l) => l.name.toLowerCase() === String(name).toLowerCase())?.color || 'gray';
const ICON_X = '<svg class="ic" viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
function labelChip(name, removable = false) {
  return `<span class="lbl c-${esc(labelColor(name))}"><i class="lbl-dot"></i>${esc(name)}${removable
    ? `<button type="button" data-unlabel="${esc(name)}" aria-label="Remove label ${esc(name)}">${ICON_X}</button>` : ''}</span>`;
}

const PEN = '<svg class="ic-clip" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
const CLIP = '<svg class="ic-clip" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.4 11.6-8.5 8.5a5.5 5.5 0 0 1-7.8-7.8l8.5-8.5a3.7 3.7 0 0 1 5.2 5.2l-8.5 8.5a1.8 1.8 0 0 1-2.6-2.6l7.8-7.8"/></svg>';
const LOCK = '<span class="ic-private" title="Private: team only"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg></span>';

function prioTag(p) {
  return PRIORITY[p] ? `<span class="pr-tag pr-${p}" title="${PRIORITY[p]} priority"><i></i>${PRIORITY[p]}</span>` : '';
}

/** The part of a screenshot (in its own px) that shows what the comment points at; null if that isn't known. */
function shotCrop(t, aspect) {
  const { width: W, height: H } = t.screenshot;
  const f = t.focus;
  if (!f || !W || !H) return null;
  const css = W / (t.viewport_w || W);          // screenshot pixels per page pixel
  const room = 56 * css;                        // keeps the pin in the picture
  const x1 = Math.min(f.x * W, f.px * W - room), x2 = Math.max((f.x + f.w) * W, f.px * W + room);
  const y1 = Math.min(f.y * H, f.py * H - room), y2 = Math.max((f.y + f.h) * H, f.py * H + room);
  const w = Math.min(W, H * aspect, Math.max((x2 - x1) * 1.12, (y2 - y1) * 1.12 * aspect, 380 * css, W * 0.35));
  const h = w / aspect;
  // Centre on the marked area, or on the pin when that area is larger than the crop.
  const at = (lo, hi, pin, size, max) => Math.min(max - size, Math.max(0, (hi - lo <= size ? (lo + hi) / 2 : pin) - size / 2));
  return { x: at(x1, x2, f.px * W, w, W), y: at(y1, y2, f.py * H, h, H), w, h };
}

/** Screenshot zoomed in on what the comment points at (older ones without that info show as they are). */
function shotImg(t, aspect, alt, attrs = '') {
  const { width: W, height: H } = t.screenshot;
  const c = shotCrop(t, aspect);
  const pc = (n) => `${(n * 100).toFixed(2)}%`;
  const style = c ? ` style="position:absolute;max-width:none;max-height:none;object-fit:fill;width:${pc(W / c.w)};height:${pc(H / c.h)};left:${pc(-c.x / c.w)};top:${pc(-c.y / c.h)}"` : '';
  return `<img src="${esc(fileUrl(t.screenshot))}" alt="${esc(alt)}" decoding="async" ${attrs}${style} />`;
}

function shortDate(ts) {
  const d = new Date(ts);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return Date.now() - ts < DAY ? timeAgo(ts) : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

function itemHtml(t) {
  const first = firstOf(t);
  const replies = t.comments.length - 1;
  const sel = state.selected.has(t.id);
  const classes = ['th-item', t.id === state.activeId && 'active', isUnread(t) && 'unread', sel && 'selected'].filter(Boolean).join(' ');
  const thumb = t.screenshot ? `<span class="th-thumb">${shotImg(t, 58 / 42, '', 'loading="lazy" ')}</span>` : '';
  return `<div class="${classes}${thumb ? ' has-thumb' : ''}" data-id="${esc(t.id)}" role="button" tabindex="0">
    <input class="th-check" type="checkbox" ${sel ? 'checked' : ''} tabindex="-1" aria-label="Select comment ${t.number}" />
    <span class="th-num n-${esc(t.status)}">${t.number}</span>
    <span class="th-main">
      <span class="th-meta"><b>${esc(first.author_name || 'Unknown')}</b>${first.is_guest ? '<span class="guest-tag">Client</span>' : ''}
        <time title="${esc(new Date(t.created_at).toLocaleString())}">${shortDate(t.created_at)}</time>
        <span class="end">${t.visibility === 'private' ? LOCK : ''}${t.assignee_name ? `<span class="assignee" title="Assigned to ${esc(t.assignee_name)}">${esc(initials(t.assignee_name))}</span>` : ''}</span>
      </span>
      ${t.kind === 'text'
        ? `<span class="th-body th-diff"><del>${esc(t.original_text || '')}</del> <ins>${t.suggested_text ? esc(t.suggested_text) : '<i>remove</i>'}</ins></span>`
        : `<span class="th-body">${esc(first.body || '')}</span>`}
      <span class="th-sub">
        <span class="st-tag"><i class="st-dot s-${esc(t.status)}"></i>${STATUS[t.status] || t.status}</span>
        ${prioTag(t.priority)}
        ${t.kind === 'text' ? `<span class="tc-tag">${PEN}Text change</span>` : ''}
        <span>${BP_LABEL[t.breakpoint] || 'Desktop'}</span>
        ${replies > 0 ? `<span>${replies} repl${replies === 1 ? 'y' : 'ies'}</span>` : ''}
        ${t.file_count ? `<span class="th-clip" title="${t.file_count} attachment${t.file_count === 1 ? '' : 's'}">${CLIP}${t.file_count}</span>` : ''}
        ${t.labels.map((l) => labelChip(l)).join('')}
      </span>
    </span>
    ${thumb}
  </div>`;
}

function renderCounts() {
  const base = state.threads.filter((t) => baseFilter(t));
  for (const k of STATUS_KEYS) {
    const el = document.querySelector(`[data-count="${k}"]`);
    if (el) el.textContent = base.filter((t) => t.status === k).length;
  }
  document.querySelectorAll('.st-chip').forEach((b) => b.setAttribute('aria-pressed', String(state.statuses.has(b.dataset.status))));
  $('status-all').textContent = state.statuses.size === STATUS_KEYS.length ? 'Clear' : 'Select all';
  const total = state.threads.length;
  $('search').placeholder = `Search ${total} comment${total === 1 ? '' : 's'}…`;
  $('count-badge').textContent = state.threads.filter((t) => t.status !== 'resolved').length;
  const fc = activeFilterCount();
  $('filter-count').hidden = !fc;
  $('filter-count').textContent = fc;
  $('sort-label').textContent = SORTS[state.sort];
  $('page-only').checked = state.pageOnly;
}

/** [[page, threads]]: the given page first, the rest in the order the current sort puts them. */
function groupByPage(items, first) {
  const groups = new Map();
  if (items.some((t) => t.page_path === first)) groups.set(first, []);
  for (const t of items) {
    if (!groups.has(t.page_path)) groups.set(t.page_path, []);
    groups.get(t.page_path).push(t);
  }
  return [...groups];
}
/** The page on screen starts open. So does everything while searching or selecting, so no match is hidden. */
function groupOpen(page, count) {
  return state.groups.get(page) ?? (count === 1 || page === state.path || state.selecting || !!state.search);
}

function renderList() {
  renderCounts();
  const items = filtered();
  const ids = new Set(items.map((t) => t.id));
  // Selection only ever covers what is on screen, so bulk actions never touch hidden comments.
  for (const id of state.selected) if (!ids.has(id)) state.selected.delete(id);
  list.classList.toggle('selecting', state.selecting);

  if (!items.length) {
    const any = state.threads.length > 0;
    list.innerHTML = any
      ? `<div class="sb-empty"><strong>No comments match</strong><span>Try other statuses, clear the search, or remove filters.</span></div>`
      : `<div class="sb-empty"><strong>No comments yet</strong>
         <span>${state.mode === 'comment' ? 'Click anywhere on the site to add one.' : 'Switch to Comment mode (C) and click anywhere on the site.'}</span></div>`;
    renderBulk(items);
    return;
  }

  const groups = groupByPage(items, state.path);
  list.innerHTML = groups.map(([page, arr]) => {
    const open = groupOpen(page, groups.length);
    const picked = state.selecting ? arr.filter((t) => state.selected.has(t.id)).length : 0;
    return `<button class="grp ${open ? '' : 'collapsed'}" data-group="${esc(page)}" type="button" aria-expanded="${open}" title="${esc(page)}"><span class="caret"><svg class="ic" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></span><span class="grp-name">${esc(pageName(page))}</span><span class="n" aria-label="${arr.length} comment${arr.length === 1 ? '' : 's'}">${picked ? `${picked} of ` : ''}${arr.length}</span></button>
      ${open ? arr.map((t) => itemHtml(t)).join('') : ''}`;
  }).join('');
  renderBulk(items);
}

/** Ids in the order the list shows them. */
function visibleIds() { return groupByPage(filtered(), state.path).flatMap(([, arr]) => arr.map((t) => t.id)); }

list.addEventListener('click', (e) => {
  const grp = e.target.closest('.grp');
  if (grp) {
    const p = grp.dataset.group;
    state.groups.set(p, grp.classList.contains('collapsed'));
    renderList();
    return;
  }
  const item = e.target.closest('.th-item');
  if (!item) return;
  if (state.selecting) toggleSelect(item.dataset.id, e.shiftKey);
  else openThread(item.dataset.id);
});
list.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('th-item')) {
    e.preventDefault();
    e.target.click();
  }
});

// ---------- status chips, search, sort, page-only ----------
document.querySelectorAll('.st-chip').forEach((b) => b.addEventListener('click', () => {
  const k = b.dataset.status;
  state.statuses.has(k) ? state.statuses.delete(k) : state.statuses.add(k);
  savePrefs();
  renderAll();
}));
$('status-all').addEventListener('click', () => {
  state.statuses = state.statuses.size === STATUS_KEYS.length ? new Set() : new Set(STATUS_KEYS);
  savePrefs();
  renderAll();
});
let searchTimer;
$('search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { if (!state.search) state.groups.clear(); state.search = e.target.value.trim().toLowerCase(); renderAll(); }, 120);
});
$('page-only').addEventListener('change', (e) => { state.pageOnly = e.target.checked; savePrefs(); renderList(); });

const sortBtn = $('sort-btn');
const sortMenu = $('sort-menu');
function closeMenus(except) {
  if (except !== 'sort') { sortMenu.hidden = true; sortBtn.setAttribute('aria-expanded', 'false'); }
  if (except !== 'export' && $('export-menu')) { $('export-menu').hidden = true; $('export-btn').setAttribute('aria-expanded', 'false'); }
  if (except !== 'filter') { filterPanel.hidden = true; $('filter-btn').setAttribute('aria-expanded', 'false'); }
}
sortBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  const open = sortMenu.hidden;
  closeMenus();
  sortMenu.hidden = !open;
  sortBtn.setAttribute('aria-expanded', String(open));
  sortMenu.querySelectorAll('[data-sort]').forEach((b) => b.classList.toggle('on', b.dataset.sort === state.sort));
});
sortMenu.addEventListener('click', (e) => {
  const b = e.target.closest('[data-sort]');
  if (!b) return;
  state.sort = b.dataset.sort;
  savePrefs();
  closeMenus();
  renderList();
});

// ---------- filter panel ----------
function option(value, label, current) {
  return `<option value="${esc(value)}" ${value === current ? 'selected' : ''}>${esc(label)}</option>`;
}
function renderFilterOptions() {
  const f = state.filters;
  const uniq = (arr) => [...new Set(arr.filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const authors = uniq(state.threads.map((t) => firstOf(t).author_name));
  const people = uniq([...state.team.map((u) => u.name), ...state.threads.flatMap((t) => t.comments.map((c) => c.author_name))]);
  const labels = uniq(state.threads.flatMap((t) => t.labels));
  const pages = uniq(state.threads.map((t) => t.page_path));
  const set = (key, html) => { const el = filterPanel.querySelector(`select[data-f="${key}"]`); if (el) el.innerHTML = html; };
  set('by', option('', 'Anyone', f.by) + authors.map((a) => option(a, a, f.by)).join(''));
  set('mention', option('', 'Anyone', f.mention) + people.map((a) => option(a, '@' + a, f.mention)).join(''));
  set('assignee', option('', 'Anyone', f.assignee) + option('__me', 'Assigned to me', f.assignee) + option('__none', 'Unassigned', f.assignee)
    + state.team.map((u) => option(u.id, u.name, f.assignee)).join(''));
  set('label', option('', 'Any label', f.label) + labels.map((l) => option(l, l, f.label)).join(''));
  set('page', option('', 'All pages', f.page) + pages.map((p) => option(p, `${pageName(p)} (${state.threads.filter((t) => t.page_path === p).length})`, f.page)).join(''));
  filterPanel.querySelectorAll('input[type=checkbox][data-f]').forEach((i) => { i.checked = !!f[i.dataset.f]; });
  filterPanel.querySelectorAll('select[data-f="time"], select[data-f="device"], select[data-f="priority"], input[type=date][data-f]').forEach((i) => { i.value = f[i.dataset.f] || ''; });
  $('fp-range').hidden = f.time !== 'custom';
  if (isTeam) renderAssignOptions();
}

$('filter-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  const open = filterPanel.hidden;
  closeMenus();
  if (open) renderFilterOptions();
  filterPanel.hidden = !open;
  $('filter-btn').setAttribute('aria-expanded', String(open));
});
filterPanel.addEventListener('click', (e) => e.stopPropagation());
filterPanel.addEventListener('change', (e) => {
  const key = e.target.dataset.f;
  if (!key) return;
  state.filters[key] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
  $('fp-range').hidden = state.filters.time !== 'custom';
  renderAll();
});
$('filter-clear').addEventListener('click', () => {
  state.filters = { ...EMPTY_FILTERS };
  renderFilterOptions();
  renderAll();
});
$('filter-done').addEventListener('click', () => closeMenus());
document.addEventListener('click', (e) => {
  if (!e.target.closest('.menu-wrap') && !e.target.closest('#filter-panel')) closeMenus();
});

// ---------- bulk selection (team) ----------
function renderAssignOptions() {
  const el = $('bulk-assign');
  if (!el) return;
  const cur = el.value;
  el.innerHTML = option('', 'Select a person', cur) + option('__none', 'Unassigned', cur) + state.team.map((u) => option(u.id, u.name, cur)).join('');
}

const visBoxes = [...document.querySelectorAll('[data-bulk-vis]')];
const bulkVis = () => visBoxes.find((b) => b.checked)?.dataset.bulkVis || '';
function resetBulk() {
  ['bulk-status', 'bulk-prio', 'bulk-assign'].forEach((id) => { $(id).value = ''; });
  visBoxes.forEach((b) => { b.checked = false; });
}

function renderBulk(items) {
  if (!isTeam) return;
  const bulk = $('bulk');
  bulk.hidden = !state.selecting;
  $('select-btn').setAttribute('aria-pressed', String(state.selecting));
  if (!state.selecting) return;
  const total = items.length;
  const n = state.selected.size;
  $('bulk-all').textContent = total && n === total ? 'Clear selection' : `Select all ${total}`;
  $('bulk-all').disabled = !total;
  $('bulk-count').textContent = `${n} comment${n === 1 ? '' : 's'} selected`;
  $('bulk-apply').disabled = !n || !(['bulk-status', 'bulk-prio', 'bulk-assign'].some((id) => $(id).value) || bulkVis());
  $('bulk-delete').disabled = !n;
}

function toggleSelect(id, range) {
  const ids = visibleIds();
  if (range && state.lastClicked && ids.includes(state.lastClicked)) {
    // Shift-click selects everything between the last clicked comment and this one.
    const [a, b] = [ids.indexOf(state.lastClicked), ids.indexOf(id)].sort((x, y) => x - y);
    const on = !state.selected.has(id);
    for (const x of ids.slice(a, b + 1)) on ? state.selected.add(x) : state.selected.delete(x);
  } else {
    state.selected.has(id) ? state.selected.delete(id) : state.selected.add(id);
  }
  state.lastClicked = id;
  renderList();
}

function setSelecting(on) {
  state.selecting = on;
  state.selected.clear();
  state.lastClicked = null;
  if (on) { closeDetail(); renderAssignOptions(); resetBulk(); state.groups.clear(); }
  renderList();
}

if (isTeam) {
  $('select-btn').addEventListener('click', () => setSelecting(!state.selecting));
  $('bulk-close').addEventListener('click', () => setSelecting(false));
  $('bulk-all').addEventListener('click', () => {
    // "Select all" = every comment left after status, search, page and filters.
    const ids = visibleIds();
    state.selected = state.selected.size === ids.length ? new Set() : new Set(ids);
    renderList();
  });
  ['bulk-status', 'bulk-prio', 'bulk-assign'].forEach((id) => $(id).addEventListener('change', () => renderBulk(filtered())));
  // Two boxes, one answer: ticking one clears the other, unticking leaves visibility as it is.
  visBoxes.forEach((b) => b.addEventListener('change', () => {
    if (b.checked) visBoxes.forEach((x) => { if (x !== b) x.checked = false; });
    renderBulk(filtered());
  }));

  // Drag the popup by its header.
  const pop = $('bulk');
  const grip = $('bulk-drag');
  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button')) return;
    e.preventDefault();
    const r = pop.getBoundingClientRect();
    const dx = e.clientX - r.left, dy = e.clientY - r.top;
    const move = (ev) => {
      pop.style.right = pop.style.bottom = 'auto';
      pop.style.left = `${Math.max(8, Math.min(window.innerWidth - r.width - 8, ev.clientX - dx))}px`;
      pop.style.top = `${Math.max(8, Math.min(window.innerHeight - r.height - 8, ev.clientY - dy))}px`;
    };
    grip.setPointerCapture(e.pointerId); // keeps the drag going over the site's iframe
    grip.addEventListener('pointermove', move);
    grip.addEventListener('lostpointercapture', () => grip.removeEventListener('pointermove', move), { once: true });
  });
  // A popup dragged to the edge of a big window must not get lost in a smaller one.
  window.addEventListener('resize', () => ['left', 'top', 'right', 'bottom'].forEach((k) => { pop.style[k] = ''; }));

  $('bulk-apply').addEventListener('click', async () => {
    const ids = [...state.selected];
    const body = { ids };
    if ($('bulk-status').value) body.status = $('bulk-status').value;
    const p = $('bulk-prio').value;
    if (p) body.priority = p === '__none' ? null : p;
    const a = $('bulk-assign').value;
    if (a) body.assignee_id = a === '__none' ? null : a;
    if (bulkVis()) body.visibility = bulkVis();
    const btn = $('bulk-apply');
    btn.disabled = true;
    try {
      const { threads } = await call(`/api/canvases/${cfg.canvasId}/bulk`, { method: 'POST', body });
      state.threads = threads;
      resetBulk();
      state.selected.clear();
      toast(`Updated ${ids.length} comment${ids.length === 1 ? '' : 's'}`);
      renderAll();
    } catch (err) { toast(err.message, true); renderBulk(filtered()); }
  });

  $('bulk-delete').addEventListener('click', async () => {
    const ids = [...state.selected];
    if (!ids.length) return;
    if (!confirm(`Delete ${ids.length} comment${ids.length === 1 ? '' : 's'} and all their replies? This can't be undone.`)) return;
    try {
      const { threads } = await call(`/api/canvases/${cfg.canvasId}/bulk`, { method: 'POST', body: { ids, delete: true } });
      state.threads = threads;
      state.selected.clear();
      toast(`Deleted ${ids.length} comment${ids.length === 1 ? '' : 's'}`);
      renderAll();
    } catch (err) { toast(err.message, true); }
  });
}

// ---------- Excel export (team) ----------
if (isTeam) {
  const btn = $('export-btn');
  const menu = $('export-menu');
  let exportImages = true;
  menu.addEventListener('change', (e) => { if (e.target.id === 'export-images') exportImages = e.target.checked; });
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = menu.hidden;
    closeMenus();
    if (open) {
      const all = state.threads.length, shown = filtered().length;
      menu.innerHTML = `<button type="button" data-export="all" ${all ? '' : 'disabled'}><span>All comments</span><span class="mono muted">${all}</span></button>
        <button type="button" data-export="view" ${shown ? '' : 'disabled'}><span>Only what's listed now</span><span class="mono muted">${shown}</span></button>
        <label class="check menu-check"><input type="checkbox" id="export-images" ${exportImages ? 'checked' : ''} /> Include images</label>`;
    }
    menu.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
  });
  menu.addEventListener('click', async (e) => {
    const which = e.target.closest('[data-export]')?.dataset.export;
    if (!which) return;
    closeMenus();
    btn.disabled = true;
    try {
      await loadThreads(); // export what's saved right now, not the last refresh
      const threads = which === 'all' ? [...state.threads].sort((a, b) => a.number - b.number) : filtered();
      const { makeXlsx } = await import('./xlsx.js');
      const images = exportImages ? await loadExportImages(threads) : null;
      const url = URL.createObjectURL(makeXlsx({ sheet: cfg.name, ...exportTable(threads, images) }));
      const a = document.createElement('a');
      const d = new Date();
      const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      a.href = url;
      a.download = `${cfg.name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Canvas'} comments ${day}.xlsx`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      toast(`Exported ${threads.length} comment${threads.length === 1 ? '' : 's'}${images?.failed ? `, ${images.failed} image${images.failed === 1 ? '' : 's'} could not be added` : ''}`, !!images?.failed);
    } catch (err) { toast(err.message, true); }
    btn.disabled = false;
  });
}

const SHEET_IMG = { w: 256, h: 160 };   // size in the sheet; stored at twice that so it stays sharp
const MAX_ATTACHED = 3;                 // attached images per comment that go in the sheet

/** Excel can't show WebP, so every picture is redrawn as a small JPEG. crop = null keeps the whole image. */
async function toJpeg(file, crop, alt) {
  const res = await fetch(fileUrl(file), { credentials: 'same-origin' });
  if (!res.ok) throw new Error('Image not available');
  const bmp = await createImageBitmap(await res.blob());
  try {
    const src = crop || { x: 0, y: 0, w: bmp.width, h: bmp.height };
    const k = Math.min(SHEET_IMG.w / src.w, SHEET_IMG.h / src.h, 1);
    const w = Math.max(1, Math.round(src.w * k)), h = Math.max(1, Math.round(src.h * k));
    const sharp = Math.min(2, Math.max(1, src.w / w));
    const cv = document.createElement('canvas');
    cv.width = Math.round(w * sharp);
    cv.height = Math.round(h * sharp);
    const g = cv.getContext('2d');
    g.fillStyle = '#fff'; // JPEG has no transparency
    g.fillRect(0, 0, cv.width, cv.height);
    g.imageSmoothingQuality = 'high';
    g.drawImage(bmp, src.x, src.y, src.w, src.h, 0, 0, cv.width, cv.height);
    const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.85));
    return { jpeg: new Uint8Array(await blob.arrayBuffer()), w, h, alt };
  } finally { bmp.close(); }
}

/** All pictures for the export, a few at a time: Map of thread id → { shot, attached: [] }. */
async function loadExportImages(threads) {
  const out = new Map();
  const jobs = [];
  out.failed = 0;
  for (const t of threads) {
    const slot = { shot: null, attached: [] };
    out.set(t.id, slot);
    if (t.screenshot) jobs.push(async () => { slot.shot = await toJpeg(t.screenshot, shotCrop(t, SHEET_IMG.w / SHEET_IMG.h), `Screenshot of comment #${t.number}`); });
    t.comments.flatMap((c) => c.files || []).filter(isImage).slice(0, MAX_ATTACHED)
      .forEach((f, i) => jobs.push(async () => { slot.attached[i] = await toJpeg(f, null, f.name || 'Attached image'); }));
  }
  let next = 0, done = 0;
  const worker = async () => {
    while (next < jobs.length) {
      try { await jobs[next++](); } catch { out.failed++; }
      if (++done % 10 === 0) toast(`Adding images… ${done} of ${jobs.length}`);
    }
  };
  if (jobs.length > 10) toast(`Adding images… 0 of ${jobs.length}`);
  await Promise.all(Array.from({ length: 6 }, worker));
  return out;
}

function exportTable(threads, images = null) {
  // Picture columns only when there is something to put in them.
  const slots = images ? [...images.values()] : [];
  const hasShots = slots.some((s) => s.shot);
  const attCols = Math.max(0, ...slots.map((s) => s.attached.length));
  const when = (ts) => new Date(ts).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const columns = [
    ['#', 6], ['Status', 14], ['Priority', 10], ['Page', 26], ['Comment', 60], ...(hasShots ? [['Screenshot', 38, 'image']] : []), ['Original text', 34], ['Suggested text', 34],
    ['Author', 20], ['From', 9], ['Assignee', 20], ['Labels', 22], ['Replies', 50], ['Files', 7],
    ...Array.from({ length: attCols }, (_, i) => [attCols > 1 ? `Attached image ${i + 1}` : 'Attached image', 38, 'image']), ['Visibility', 11],
    ['Device', 10], ['Browser', 16], ['OS', 14], ['Screen size', 13],
    ['Created', 17, 'date'], ['Last updated', 17, 'date'], ['Resolved', 17, 'date'], ['Open comment', 16, 'link'],
  ].map(([title, width, type]) => ({ title, width, type }));
  const rows = threads.map((t) => {
    const [first = {}, ...replies] = t.comments;
    const pic = images?.get(t.id);
    return [
      t.number, STATUS[t.status] || t.status, PRIORITY[t.priority] || '', pageName(t.page_path), first.body || '', ...(hasShots ? [pic?.shot] : []),
      t.original_text || '', t.kind === 'text' ? (t.suggested_text || '(remove this text)') : '',
      first.author_name || '', first.is_guest ? 'Client' : 'Team', t.assignee_name || '', t.labels.join(', '),
      replies.map((c) => `${c.author_name} (${when(c.created_at)}): ${c.body}`).join('\n'), t.file_count || '',
      ...Array.from({ length: attCols }, (_, i) => pic?.attached[i]),
      t.visibility === 'private' ? 'Private' : 'Public', BP_LABEL[t.breakpoint] || 'Desktop', t.browser || '', t.os || '', screenSize(t),
      t.created_at, t.updated_at, t.status === 'resolved' ? t.resolved_at : null,
      { text: 'Open comment', url: `${location.origin}/app/c/${cfg.canvasId}?comment=${t.number}` },
    ];
  });
  return { columns, rows };
}

// ---------- detail ----------
function markRead(t) {
  if (!isTeam || !isUnread(t)) return;
  t.read_at = Date.now();
  call(`/api/threads/${t.id}/read`, { method: 'POST' }).then((r) => { if (r.read_at) t.read_at = r.read_at; }).catch(() => {});
}

/** Keeps the open comment's number in the address bar, so copying the URL links straight to it. */
function syncUrl(number) {
  const url = new URL(location.href);
  if (number) url.searchParams.set('comment', number);
  else url.searchParams.delete('comment');
  if (url.href !== location.href) history.replaceState(history.state, '', url);
}

/** Order for next/previous: the list's order, plus the open comment if the filters now hide it. */
function navIds() {
  const items = state.threads.filter((t) => t.id === state.detailId || (state.statuses.has(t.status) && baseFilter(t, { ignorePageOnly: true })));
  const scope = state.pageOnly ? items.filter((t) => t.id === state.detailId || t.page_path === state.navPath) : items;
  return groupByPage(sortThreads(scope), state.navPath).flatMap(([, arr]) => arr.map((t) => t.id));
}
function stepThread(by) {
  const ids = navIds();
  const next = ids[ids.indexOf(state.detailId) + by];
  if (next) openThread(next, { step: true });
}

const replyDrafts = new Map(); // unsent reply text per comment, so moving between comments doesn't lose it
detail.addEventListener('input', (e) => { if (e.target.name === 'body') replyDrafts.set(state.detailId, e.target.value); });

function openThread(id, { fromPin = false, step = false } = {}) {
  const t = state.threads.find((x) => x.id === id);
  if (!t) return;
  if (state.selecting) setSelecting(false);
  closeLabelPop();
  state.activeId = id;
  state.detailId = id;
  state.editing = null;
  // Fixed while stepping: the page on screen changes along the way, and the order must not change with it.
  if (!step || !state.navPath) state.navPath = step ? t.page_path : state.path;
  syncUrl(t.number);
  sidebar.classList.add('open');
  showSidebar(true);
  markRead(t);

  if (t.breakpoint && t.breakpoint !== state.bp && !fromPin && window.innerWidth > 860) {
    // Back to the width it was left at, unless that doesn't fit the device it is filed under.
    setWidth(bpFor(t.viewport_w) === t.breakpoint && t.breakpoint !== 'desktop' ? t.viewport_w : BP_WIDTH[t.breakpoint]);
  }

  if (t.page_path !== state.path) {
    state.pendingFocus = id;
    loadFrame(t.page_path);
  } else if (!state.ready) {
    state.pendingFocus = id; // the page is still loading
  } else if (!fromPin) {
    toFrame({ type: 'tc:focus', id });
  }
  toFrame({ type: 'tc:active', id });
  syncPins();
  renderList();
  renderDetail(true);
}

function closeDetail() {
  if (!state.detailId && !state.activeId) return;
  closeLabelPop();
  state.detailId = null;
  state.activeId = null;
  state.editing = null;
  syncUrl(null);
  detail.hidden = true;
  toFrame({ type: 'tc:active', id: null });
  syncPins();
  renderList();
}

function mentionNames() {
  const names = [...state.team.map((u) => u.name), ...state.threads.flatMap((t) => t.comments.map((c) => c.author_name))];
  return [...new Set(names.filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

// ---------- @mention autocomplete (reply box) ----------
const mentionBox = document.createElement('div');
mentionBox.className = 'mention-pop';
mentionBox.hidden = true;
mentionBox.setAttribute('role', 'listbox');
mentionBox.setAttribute('aria-label', 'Mention someone');
document.body.appendChild(mentionBox);
const mention = { input: null, items: [], index: 0, start: -1 };
function mentionQuery(input) {
  const pos = input.selectionStart;
  const m = /(^|\s)@([^@\n]{0,30})$/.exec(input.value.slice(0, pos));
  return m ? { start: pos - m[2].length - 1, q: m[2].toLowerCase() } : null;
}
function hideMentionBox() { mentionBox.hidden = true; mention.items = []; mention.input = null; }
function showMentionBox(input) {
  const mq = mentionQuery(input);
  const names = mentionNames().filter((n) => n !== cfg.user?.name);
  const items = mq ? names.filter((n) => n.toLowerCase().startsWith(mq.q) || n.toLowerCase().includes(' ' + mq.q)).slice(0, 6) : [];
  if (!mq || !items.length || (items.length === 1 && items[0].toLowerCase() === mq.q)) { hideMentionBox(); return; }
  mention.input = input;
  mention.items = items;
  mention.start = mq.start;
  mention.index = Math.min(mention.index, items.length - 1);
  mentionBox.innerHTML = items.map((n, i) => `<button type="button" role="option" aria-selected="${i === mention.index}" class="${i === mention.index ? 'on' : ''}" data-mi="${i}"><span class="mp-av">${esc(initials(n))}</span>${esc(n)}</button>`).join('');
  const r = input.getBoundingClientRect();
  mentionBox.hidden = false;
  const h = mentionBox.offsetHeight;
  mentionBox.style.left = `${r.left}px`;
  mentionBox.style.width = `${Math.min(280, r.width)}px`;
  mentionBox.style.top = `${Math.max(8, r.top - h - 6)}px`;
}
function pickMentionName(i) {
  const input = mention.input;
  const name = mention.items[i];
  if (!input || !name) return;
  const pos = input.selectionStart;
  input.value = input.value.slice(0, mention.start) + '@' + name + ' ' + input.value.slice(pos);
  const caret = mention.start + name.length + 2;
  input.setSelectionRange(caret, caret);
  hideMentionBox();
  input.focus();
}
mentionBox.addEventListener('mousedown', (e) => {
  const b = e.target.closest('[data-mi]');
  if (b) { e.preventDefault(); pickMentionName(Number(b.dataset.mi)); }
});
document.addEventListener('input', (e) => {
  if (e.target.matches?.('.dt-reply textarea, .cm-edit textarea')) { mention.index = 0; showMentionBox(e.target); }
});
document.addEventListener('keydown', (e) => {
  if (mentionBox.hidden || e.target !== mention.input) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    mention.index = (mention.index + (e.key === 'ArrowDown' ? 1 : -1) + mention.items.length) % mention.items.length;
    showMentionBox(e.target);
  } else if ((e.key === 'Enter' && !e.ctrlKey && !e.metaKey) || e.key === 'Tab') {
    e.preventDefault();
    e.stopImmediatePropagation();
    pickMentionName(mention.index);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    e.stopImmediatePropagation();
    hideMentionBox();
  }
}, true);
document.addEventListener('focusout', (e) => { if (e.target === mention.input) setTimeout(hideMentionBox, 150); });

function withMentions(text) {
  // Highlight @Name for known people (escaped first, so this is safe HTML).
  const names = [...new Set([...state.team.map((u) => u.name), ...state.threads.flatMap((t) => t.comments.map((c) => c.author_name))])]
    .filter(Boolean).sort((a, b) => b.length - a.length);
  let html = esc(text);
  for (const n of names) {
    const safe = esc('@' + n).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    html = html.replace(new RegExp(safe, 'gi'), (m) => `<span class="mention">${m}</span>`);
  }
  return html;
}

function propsHtml(t) {
  if (!isTeam) return `<div class="dt-props"><span>Status</span><span class="st-tag"><i class="st-dot s-${esc(t.status)}"></i>${STATUS[t.status]}</span>
    ${t.priority ? `<span>Priority</span>${prioTag(t.priority)}` : ''}
    ${t.labels.length ? `<span>Labels</span><span class="dt-labels">${t.labels.map((l) => labelChip(l)).join('')}</span>` : ''}</div>`;
  return `<div class="dt-props">
    <span>Status</span>
    <select class="select" data-prop="status">${STATUS_KEYS.map((k) => option(k, STATUS[k], t.status)).join('')}</select>
    <span>Priority</span>
    <select class="select" data-prop="priority">${option('', 'Not set', t.priority || '')}${PRIORITY_KEYS.map((k) => option(k, PRIORITY[k], t.priority || '')).join('')}</select>
    <span>Assignee</span>
    <select class="select" data-prop="assignee_id">${option('', 'Unassigned', t.assignee_id || '')}${state.team.map((u) => option(u.id, u.name, t.assignee_id || '')).join('')}</select>
    <span>Visibility</span>
    <span class="vis-toggle" role="group" aria-label="Visibility">
      <button type="button" data-vis="public" class="${t.visibility !== 'private' ? 'on' : ''}">Public</button>
      <button type="button" data-vis="private" class="${t.visibility === 'private' ? 'on' : ''}">Private</button>
    </span>
    <span>Labels</span>
    <span class="dt-labels">${t.labels.map((l) => labelChip(l, true)).join('')}
      <button type="button" class="lbl-add" data-act="labels" aria-haspopup="dialog" aria-label="Add or remove labels"><svg class="ic" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>${t.labels.length ? '' : '<span>Add label</span>'}</button>
    </span>
  </div>`;
}

const screenSize = (t) => (t.viewport_w ? `${t.viewport_w}${t.viewport_h ? `×${t.viewport_h}` : 'px wide'}` : '');

/** "Comment left on": page, browser, OS and screen size. The server only sends these to the team. */
function leftOnHtml(t) {
  if (!isTeam) return '';
  const who = [t.browser, t.os].filter(Boolean).join(' · ');
  const size = [BP_LABEL[t.breakpoint] || 'Desktop', screenSize(t)].filter(Boolean).join(' · ');
  return `<section class="dt-left" aria-label="Comment left on">
      <small>Comment left on</small>
      <a href="${esc(cfg.origin + t.page_path)}" target="_blank" rel="noopener" title="${esc(t.page_title || t.page_path)}">${esc(pageName(t.page_path))}</a>
      ${who ? `<span>${esc(who)}</span>` : ''}
      <span>${esc(size)}</span>
    </section>`;
}

// ---------- activity log ----------
const ACT_SHORT = 6; // entries shown before "Show all"
const activity = { id: null, at: 0, events: null, failed: false, open: true, all: false };
const ACT_TAG = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8Z"/><path d="M7.8 7.8h.01"/></svg>';
const ACT_USER = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0"/></svg>';
const ACT_EYE = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.6"/></svg>';
const ACT_BIN = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4.5h6V7M6.5 7l.8 12.5h9.4L17.5 7"/></svg>';

/** [icon, what happened] for one entry; text is escaped here. */
function eventParts(e) {
  const b = (v) => `<b>${esc(v)}</b>`;
  const label = (v) => `<b>“${esc(v)}”</b>`;
  switch (e.type) {
    case 'created': return [`<span class="ac-av">${esc(initials(e.actor_name))}</span>`, 'created this comment'];
    case 'status': return [`<i class="st-dot s-${esc(e.to_val)}"></i>`, `changed status from ${b(STATUS[e.from_val] || e.from_val)} to ${b(STATUS[e.to_val] || e.to_val)}`];
    case 'priority': {
      const icon = e.to_val ? `<span class="pr-tag pr-${esc(e.to_val)}"><i></i></span>` : '<i class="st-dot"></i>';
      if (!e.to_val) return [icon, `cleared the priority (was ${b(PRIORITY[e.from_val] || e.from_val)})`];
      return [icon, e.from_val ? `changed priority from ${b(PRIORITY[e.from_val] || e.from_val)} to ${b(PRIORITY[e.to_val] || e.to_val)}` : `set priority to ${b(PRIORITY[e.to_val] || e.to_val)}`];
    }
    case 'assignee': return [ACT_USER, e.to_val ? `assigned this to ${b(e.to_val)}` : `unassigned ${b(e.from_val || 'this')}`];
    case 'visibility': return [ACT_EYE, e.to_val === 'private' ? 'made this private' : 'made this public'];
    case 'label_add': return [ACT_TAG, `added the label ${label(e.to_val)}`];
    case 'label_remove': return [ACT_TAG, `removed the label ${label(e.from_val)}`];
    case 'edited': return [PEN, `edited their comment${e.from_val ? `<span class="ac-old">Before: “${esc(e.from_val.length > 200 ? `${e.from_val.slice(0, 200)}…` : e.from_val)}”</span>` : ''}`];
    case 'reply_deleted': return [ACT_BIN, `deleted a comment by ${b(e.from_val || 'someone')}`];
    default: return ['<i class="st-dot"></i>', 'updated this comment'];
  }
}

function activityHtml(t) {
  const list = activity.id === t.id ? activity.events : null;
  let body = `<p class="ac-note">${activity.failed ? 'Could not load the activity.' : 'Loading…'}</p>`;
  if (list) {
    const shown = activity.all ? list : list.slice(0, ACT_SHORT);
    body = `<ol>${shown.map((e) => {
      const [icon, text] = eventParts(e);
      const d = new Date(e.created_at);
      return `<li><span class="ac-ic">${icon}</span><span class="ac-tx"><b>${esc(e.actor_name)}</b>${e.is_guest ? ' <span class="guest-tag">Client</span>' : ''} ${text}</span><time datetime="${d.toISOString()}" title="${esc(d.toLocaleString())}">${timeAgo(e.created_at)}</time></li>`;
    }).join('')}</ol>${list.length > shown.length ? `<button type="button" class="btn btn-ghost btn-sm" data-act="all-activity">Show all ${list.length}</button>` : ''}`;
  }
  return `<details class="dt-activity" ${activity.open ? 'open' : ''}><summary><span>Activity</span><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></summary>${body}</details>`;
}

/** Fetches the log when a comment is opened, and again whenever that comment has changed. */
async function loadActivity(t) {
  if (activity.id === t.id && activity.at === t.updated_at) return;
  if (activity.id !== t.id) { activity.events = null; activity.all = false; }
  const { id, updated_at: at } = t;
  Object.assign(activity, { id, at, failed: false });
  let events = null;
  try { ({ events } = await call(`/api/threads/${id}/activity`)); } catch { /* shown below */ }
  if (activity.id !== id || activity.at !== at) return; // another comment or a newer change took over
  if (events) activity.events = events;
  else { activity.failed = true; activity.at = 0; }
  const el = detail.querySelector('.dt-activity');
  if (el && state.detailId === id) el.outerHTML = activityHtml(t);
}
detail.addEventListener('toggle', (e) => { if (e.target.matches?.('.dt-activity')) activity.open = e.target.open; }, true);

function renderDetail(fresh = false) {
  const t = state.threads.find((x) => x.id === state.detailId);
  if (!t) { detail.hidden = true; return; }
  detail.hidden = false;

  if (fresh || !detail.querySelector('.dt-comments')) {
    if (typeof clearReplyFiles === 'function' && replyFiles.length) clearReplyFiles();
    detail.innerHTML = `
      <div class="dt-nav">
        <button class="btn btn-ghost btn-sm" data-act="close" type="button"><svg class="ic" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg>Back</button>
        <div class="dt-step">
          <button class="btn btn-ghost btn-sm" data-act="prev" type="button" title="Previous comment" aria-label="Previous comment"><svg class="ic" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg></button>
          <span data-pos></span>
          <button class="btn btn-ghost btn-sm" data-act="next" type="button" title="Next comment" aria-label="Next comment"><svg class="ic" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg></button>
        </div>
      </div>
      <div class="dt-head">
        <span class="th-num n-${esc(t.status)}" data-num>${t.number}</span>
        <span class="grow"><strong>Comment #${t.number}</strong><span class="mono">${esc(t.page_path)} · ${BP_LABEL[t.breakpoint] || 'Desktop'}</span></span>
        ${isTeam ? `<button class="resolve-btn" data-act="resolve" type="button"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="m7.8 12.3 2.9 2.9 5.5-5.7"/></svg></button>
        <button class="btn btn-ghost btn-sm icon-btn" data-act="delete" type="button" title="Delete thread" aria-label="Delete thread"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6"/></svg></button>` : ''}
      </div>
      <div data-props></div>
      <div class="dt-comments"></div>
      <form class="dt-reply">
        <textarea class="textarea" name="body" placeholder="Reply… use @name to mention" maxlength="5000" required></textarea>
        <div class="att-chips" data-chips></div>
        <input type="file" data-files multiple accept="image/png,image/jpeg,image/gif,image/webp,application/pdf" hidden />
        <div class="dt-reply-row">
          <button class="clip-btn" type="button" data-act="attach" title="Attach images or PDF (or paste)" aria-label="Attach files">${CLIP}</button>
          <span class="hint">Ctrl + Enter to send</span><button class="btn btn-primary btn-sm" type="submit">Reply</button>
        </div>
      </form>
`;
    detail.querySelector('.dt-reply textarea').value = replyDrafts.get(t.id) || '';
  }
  const ids = navIds();
  const pos = ids.indexOf(t.id);
  detail.querySelector('[data-pos]').textContent = `${pos + 1} of ${ids.length}`;
  detail.querySelector('[data-act="prev"]').disabled = pos <= 0;
  detail.querySelector('[data-act="next"]').disabled = pos >= ids.length - 1;
  const num = detail.querySelector('[data-num]');
  num.className = `th-num n-${t.status}`;
  const resolve = detail.querySelector('[data-act="resolve"]');
  if (resolve) {
    const done = t.status === 'resolved';
    // Icon-only toggle: the label and pressed state carry the meaning for screen readers.
    const label = done ? `Reopen comment #${t.number}` : `Resolve comment #${t.number}`;
    resolve.classList.toggle('done', done);
    resolve.setAttribute('aria-pressed', String(done));
    resolve.setAttribute('aria-label', label);
    resolve.title = done ? 'Resolved. Click to reopen' : 'Resolve';
  }
  detail.querySelector('[data-props]').innerHTML = propsHtml(t);
  if (!labelPop.hidden) renderLabelPop();

  // A refresh must not wipe what is being typed into an open edit box.
  if (state.editing && detail.querySelector('.cm-edit')) return;

  const shotHtml = t.screenshot ? `<figure class="dt-shot">
      <button type="button" class="${t.focus ? 'zoomed' : ''}" data-view="${esc(t.screenshot.id)}" aria-label="View full screenshot of comment #${t.number}">
        ${shotImg(t, 16 / 10, `Screenshot of what comment #${t.number} points at`)}</button>
      <figcaption>${t.focus ? 'Click for the full screenshot' : `Screenshot · ${esc(t.page_path)}`}</figcaption></figure>` : '';
  const diffHtml = t.kind === 'text' ? `<section class="tc-diff" aria-label="Suggested text change">
      <div class="tc-diff-head">${PEN}<b>Text change</b><button type="button" class="btn btn-ghost btn-sm" data-copy-text>Copy new text</button></div>
      <div class="tc-old"><small>Original</small><p>${esc(t.original_text || '')}</p></div>
      <div class="tc-new"><small>Suggested</small><p>${t.suggested_text ? esc(t.suggested_text) : '<i>Remove this text</i>'}</p></div>
    </section>` : '';
  detail.querySelector('.dt-comments').innerHTML = diffHtml + shotHtml + leftOnHtml(t) + t.comments.map((c) => `
    <div class="cm ${c.is_guest ? 'guest' : ''}">
      <span class="cm-av">${esc(initials(c.author_name))}</span>
      <div>
        <div class="cm-head"><b>${esc(c.author_name)}</b>${c.is_guest ? '<span class="guest-tag">Client</span>' : ''}<time datetime="${new Date(c.created_at).toISOString()}" title="${new Date(c.created_at).toLocaleString()}">${timeAgo(c.created_at)}</time>${c.edited_at ? `<span class="cm-edited" title="Edited ${esc(new Date(c.edited_at).toLocaleString())}">(edited)</span>` : ''}
          ${isTeam ? `<span class="cm-acts">${c.user_id && c.user_id === cfg.user?.id ? `<button class="cm-del" data-edit-cm="${esc(c.id)}" type="button">Edit</button>` : ''}<button class="cm-del" data-del="${esc(c.id)}" type="button">Delete</button></span>` : ''}</div>
        ${state.editing === c.id
          ? `<div class="cm-edit"><textarea class="textarea" name="edit" maxlength="5000" aria-label="Edit comment">${esc(c.body)}</textarea>
              <div><button class="btn btn-ghost btn-sm" type="button" data-act="edit-cancel">Cancel</button><button class="btn btn-primary btn-sm" type="button" data-act="edit-save">Save</button></div></div>`
          : c.body ? `<div class="cm-body">${withMentions(c.body)}</div>` : ''}
        ${filesHtml(c.files || [])}
      </div>
    </div>`).join('') + activityHtml(t);
  loadActivity(t);
}

function filesHtml(files) {
  if (!files.length) return '';
  return `<div class="cm-files">${files.map((f) => `<span class="cm-file">
    ${isImage(f)
      ? `<button type="button" class="cm-img" data-view="${esc(f.id)}" aria-label="View ${esc(f.name)}"><img src="${esc(fileUrl(f))}" alt="${esc(f.name)}" loading="lazy" decoding="async" /></button>`
      : `<a class="cm-doc" href="${esc(fileUrl(f))}" target="_blank" rel="noopener"><b>PDF</b><span>${esc(f.name)}</span><small>${fmtSize(f.size)}</small></a>`}
    ${isTeam ? `<button type="button" class="cm-file-del" data-delfile="${esc(f.id)}" aria-label="Remove ${esc(f.name)}"><svg class="ic" viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg></button>` : ''}
  </span>`).join('')}</div>`;
}

// ---------- lightbox ----------
const lightbox = document.createElement('dialog');
lightbox.className = 'lightbox';
lightbox.setAttribute('aria-label', 'Image preview');
lightbox.innerHTML = `<div class="lb-bar"><span class="lb-title"></span><span class="lb-count mono"></span>
  <a class="btn btn-ghost btn-sm lb-open" target="_blank" rel="noopener">Open original</a>
  <button class="btn btn-ghost btn-sm" type="button" data-lb="close" aria-label="Close preview"><svg class="ic" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg></button></div>
  <button class="lb-nav prev" type="button" data-lb="prev" aria-label="Previous image"><svg class="ic" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg></button>
  <img class="lb-img" alt="" />
  <button class="lb-nav next" type="button" data-lb="next" aria-label="Next image"><svg class="ic" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg></button>`;
document.body.appendChild(lightbox);
let lbItems = [];
let lbIndex = 0;
function showLb(i) {
  lbIndex = (i + lbItems.length) % lbItems.length;
  const f = lbItems[lbIndex];
  const img = lightbox.querySelector('.lb-img');
  img.src = fileUrl(f);
  img.alt = f.kind === 'screenshot' ? 'Screenshot' : f.name;
  lightbox.querySelector('.lb-title').textContent = f.kind === 'screenshot' ? 'Screenshot' : f.name;
  lightbox.querySelector('.lb-count').textContent = lbItems.length > 1 ? `${lbIndex + 1} / ${lbItems.length}` : '';
  lightbox.querySelector('.lb-open').href = fileUrl(f);
  lightbox.querySelectorAll('.lb-nav').forEach((b) => { b.hidden = lbItems.length < 2; });
}
function openLightbox(t, fileId) {
  lbItems = [t.screenshot, ...t.comments.flatMap((c) => c.files || [])].filter((f) => f && isImage(f));
  const i = lbItems.findIndex((f) => f.id === fileId);
  if (i < 0) return;
  showLb(i);
  lightbox.showModal();
}
lightbox.addEventListener('click', (e) => {
  const a = e.target.closest('[data-lb]')?.dataset.lb;
  if (a === 'close' || e.target === lightbox) lightbox.close();
  if (a === 'prev') showLb(lbIndex - 1);
  if (a === 'next') showLb(lbIndex + 1);
});
lightbox.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowLeft') showLb(lbIndex - 1);
  if (e.key === 'ArrowRight') showLb(lbIndex + 1);
});

// ---------- reply attachments ----------
let replyFiles = [];
function renderReplyFiles() {
  const box = detail.querySelector('[data-chips]');
  if (!box) return;
  box.innerHTML = replyFiles.map((f, i) => `<span class="att-chip" title="${esc(f.file.name)}">
    ${f.url ? `<img src="${f.url}" alt="" />` : '<b>PDF</b>'}
    <button type="button" data-unfile="${i}" aria-label="Remove ${esc(f.file.name)}"><svg class="ic" viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg></button></span>`).join('');
}
function clearReplyFiles() {
  replyFiles.forEach((f) => f.url && URL.revokeObjectURL(f.url));
  replyFiles = [];
  renderReplyFiles();
}
function addReplyFiles(list) {
  for (const f of list) {
    if (replyFiles.length >= 10) { toast('Up to 10 files per comment', true); break; }
    if (!OK_TYPES.test(f.type)) { toast('Only PNG, JPG, GIF, WebP and PDF files', true); continue; }
    if (f.size > MAX_BYTES) { toast(`${f.name} is over 10 MB`, true); continue; }
    replyFiles.push({ file: f, url: /^image\//.test(f.type) ? URL.createObjectURL(f) : null });
  }
  renderReplyFiles();
}
detail.addEventListener('change', (e) => {
  if (e.target.matches('[data-files]')) { addReplyFiles(e.target.files); e.target.value = ''; }
});
detail.addEventListener('paste', (e) => {
  if (!e.target.closest('.dt-reply')) return;
  const fl = e.clipboardData?.files;
  if (fl && fl.length) { e.preventDefault(); addReplyFiles(fl); }
});
detail.addEventListener('dragover', (e) => {
  const f = e.target.closest('.dt-reply');
  if (f) { e.preventDefault(); f.classList.add('drop'); }
});
detail.addEventListener('dragleave', (e) => e.target.closest('.dt-reply')?.classList.remove('drop'));
detail.addEventListener('drop', (e) => {
  const f = e.target.closest('.dt-reply');
  if (!f) return;
  e.preventDefault();
  f.classList.remove('drop');
  if (e.dataTransfer?.files.length) addReplyFiles(e.dataTransfer.files);
});

// ---------- label picker (search, toggle, create) ----------
const labelPop = document.createElement('div');
labelPop.className = 'label-pop';
labelPop.hidden = true;
labelPop.setAttribute('role', 'dialog');
labelPop.setAttribute('aria-label', 'Labels');
labelPop.innerHTML = `
  <div class="lp-list-view">
    <label class="lp-search"><svg class="ic" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
      <input type="text" data-lp-search placeholder="Search labels…" aria-label="Search labels" autocomplete="off" maxlength="30" /></label>
    <div class="lp-list" role="listbox" aria-multiselectable="true" aria-label="Labels"></div>
    <button type="button" class="lp-create-btn" data-lp="new">Create a new label</button>
  </div>
  <form class="lp-create-view" hidden>
    <div class="lp-create-head"><button type="button" class="lp-back" data-lp="back" aria-label="Back to labels"><svg class="ic" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5M11 18l-6-6 6-6"/></svg></button><b data-lp-title>New label</b></div>
    <input class="input" data-lp-name placeholder="Label name" maxlength="30" required aria-label="Label name" />
    <div class="lp-swatches" role="radiogroup" aria-label="Colour">${LABEL_COLORS.map((c) => `<button type="button" role="radio" class="lp-sw c-${c}" data-color="${c}" aria-label="${c}"><i class="lbl-dot"></i></button>`).join('')}</div>
    <button type="submit" class="btn btn-primary btn-sm" data-lp-submit>Create label</button>
    <button type="button" class="lp-delete" data-lp="delete" hidden>Delete label</button>
  </form>`;
document.body.appendChild(labelPop);
const lpSearch = labelPop.querySelector('[data-lp-search]');
const lpList = labelPop.querySelector('.lp-list');
const lpListView = labelPop.querySelector('.lp-list-view');
const lpCreate = labelPop.querySelector('.lp-create-view');
const lpName = labelPop.querySelector('[data-lp-name]');
let lpAnchor = null;
let lpColor = 'blue';
let lpActive = 0;
let lpEditing = null; // name of the label being edited, or null when creating
const lpTitle = labelPop.querySelector('[data-lp-title]');
const lpSubmit = labelPop.querySelector('[data-lp-submit]');
const lpDelete = labelPop.querySelector('[data-lp="delete"]');
const ICON_EDIT = '<svg class="ic" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';

function lpThread() { return state.threads.find((x) => x.id === state.detailId); }
function lpMatches() {
  const q = lpSearch.value.trim().toLowerCase();
  return (state.labels || []).filter((l) => !q || l.name.toLowerCase().includes(q));
}
function renderLabelPop() {
  const t = lpThread();
  if (!t) { closeLabelPop(); return; }
  const items = lpMatches();
  lpActive = Math.min(lpActive, Math.max(0, items.length - 1));
  const q = lpSearch.value.trim();
  lpList.innerHTML = items.length
    ? items.map((l, i) => {
      const on = t.labels.some((x) => x.toLowerCase() === l.name.toLowerCase());
      return `<div class="lp-row ${i === lpActive ? 'active' : ''}">
        <button type="button" role="option" aria-selected="${on}" class="lp-item c-${esc(l.color)}" data-label="${esc(l.name)}">
          <i class="lbl-dot"></i><span>${esc(l.name)}</span>${on ? '<svg class="ic lp-check" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>' : ''}</button>
        ${cfg.editLabels ? `<button type="button" class="lp-edit" data-edit="${esc(l.name)}" aria-label="Edit label ${esc(l.name)}" title="Rename, recolour or delete">${ICON_EDIT}</button>` : ''}
      </div>`;
    }).join('')
    : `<p class="lp-empty">No labels match “${esc(q)}”.</p>`;
  labelPop.querySelector('[data-lp="new"]').textContent = q && !items.some((l) => l.name.toLowerCase() === q.toLowerCase())
    ? `Create “${q}”` : 'Create a new label';
}
function placeLabelPop() {
  if (!lpAnchor) return;
  const r = lpAnchor.getBoundingClientRect();
  const w = labelPop.offsetWidth, h = labelPop.offsetHeight;
  let left = Math.min(r.left, window.innerWidth - w - 8);
  let top = r.bottom + 6;
  if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
  labelPop.style.left = `${Math.max(8, left)}px`;
  labelPop.style.top = `${top}px`;
}
function showListView() {
  lpCreate.hidden = true;
  lpListView.hidden = false;
  renderLabelPop();
  placeLabelPop();
  lpSearch.focus();
}
function openLabelPop(anchor) {
  lpAnchor = anchor;
  lpEditing = null;
  lpSearch.value = '';
  lpActive = 0;
  labelPop.hidden = false;
  showListView();
}
function closeLabelPop(refocus = false) {
  if (labelPop.hidden) return;
  labelPop.hidden = true;
  if (refocus) detail.querySelector('.lbl-add')?.focus();
}
function setSwatch(c) {
  lpColor = c;
  labelPop.querySelectorAll('.lp-sw').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.color === c)));
}
function showCreateView(editName = null) {
  lpEditing = editName;
  lpListView.hidden = true;
  lpCreate.hidden = false;
  lpTitle.textContent = editName ? 'Edit label' : 'New label';
  lpSubmit.textContent = editName ? 'Save' : 'Create label';
  lpDelete.hidden = !editName;
  if (editName) {
    const l = (state.labels || []).find((x) => x.name === editName);
    lpName.value = editName;
    setSwatch(l?.color || 'gray');
  } else {
    lpName.value = lpSearch.value.trim();
    const used = new Set((state.labels || []).map((l) => l.color));
    setSwatch(LABEL_COLORS.find((c) => !used.has(c)) || LABEL_COLORS[(state.labels || []).length % LABEL_COLORS.length]);
  }
  placeLabelPop();
  lpName.focus();
  if (editName) lpName.select();
}
async function deleteLabel(name) {
  const used = state.threads.filter((t) => t.labels.some((x) => x.toLowerCase() === name.toLowerCase())).length;
  const msg = `Delete the label “${name}”?\n\nIt will be removed from every comment that uses it, on all canvases${used ? ` (${used} on this canvas)` : ''}. This cannot be undone.`;
  if (!confirm(msg)) return;
  try {
    const { labels } = await call(`/api/labels?name=${encodeURIComponent(name)}`, { method: 'DELETE' });
    state.labels = labels;
    lpEditing = null;
    await loadThreads();
    toast(`Label “${name}” deleted`);
    showListView();
  } catch (err) { toast(err.message, true); }
}
async function toggleLabel(name) {
  const t = lpThread();
  if (!t) return;
  const has = t.labels.some((x) => x.toLowerCase() === name.toLowerCase());
  const labels = has ? t.labels.filter((x) => x.toLowerCase() !== name.toLowerCase()) : [...t.labels, name];
  try { await patchThread(t, { labels }); } catch (err) { toast(err.message, true); }
  renderLabelPop();
  placeLabelPop();
}
labelPop.addEventListener('click', (e) => {
  const item = e.target.closest('[data-label]');
  const act = e.target.closest('[data-lp]')?.dataset.lp;
  const sw = e.target.closest('[data-color]');
  const edit = e.target.closest('[data-edit]')?.dataset.edit;
  if (item) toggleLabel(item.dataset.label);
  if (edit) showCreateView(edit);
  if (act === 'delete' && lpEditing) deleteLabel(lpEditing);
  if (act === 'new') showCreateView();
  if (act === 'back') { lpEditing = null; showListView(); }
  if (sw) setSwatch(sw.dataset.color);
});
lpSearch.addEventListener('input', () => { lpActive = 0; renderLabelPop(); });
lpSearch.addEventListener('keydown', (e) => {
  const items = lpMatches();
  if (e.key === 'ArrowDown') { e.preventDefault(); lpActive = Math.min(items.length - 1, lpActive + 1); renderLabelPop(); lpList.querySelector('.active')?.scrollIntoView({ block: 'nearest' }); }
  if (e.key === 'ArrowUp') { e.preventDefault(); lpActive = Math.max(0, lpActive - 1); renderLabelPop(); lpList.querySelector('.active')?.scrollIntoView({ block: 'nearest' }); }
  if (e.key === 'Enter') {
    e.preventDefault();
    if (items[lpActive]) toggleLabel(items[lpActive].name);
    else if (lpSearch.value.trim()) showCreateView();
  }
});
lpCreate.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = lpName.value.trim();
  if (!name) return;
  if (lpEditing) {
    const old = lpEditing;
    const merging = name.toLowerCase() !== old.toLowerCase() && (state.labels || []).some((l) => l.name.toLowerCase() === name.toLowerCase());
    if (merging && !confirm(`“${name}” already exists. Merge “${old}” into it on every comment?`)) return;
    try {
      const { labels } = await call('/api/labels', { method: 'PATCH', body: { name: old, new_name: name, color: lpColor } });
      state.labels = labels;
      lpEditing = null;
      if (name !== old) await loadThreads(); else renderAll();
      toast(name !== old ? `Renamed to “${name}”` : 'Label updated');
      showListView();
    } catch (err) { toast(err.message, true); }
    return;
  }
  try {
    const { labels } = await call('/api/labels', { method: 'POST', body: { name, color: lpColor } });
    state.labels = labels;
    lpSearch.value = '';
    const t = lpThread();
    if (t && !t.labels.some((x) => x.toLowerCase() === name.toLowerCase())) await patchThread(t, { labels: [...t.labels, name] });
    else renderAll();
    showListView();
  } catch (err) { toast(err.message, true); }
});
labelPop.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeLabelPop(true); }
});
document.addEventListener('pointerdown', (e) => {
  if (!labelPop.hidden && !labelPop.contains(e.target) && !e.target.closest('.lbl-add')) closeLabelPop();
}, true);
window.addEventListener('resize', () => { if (!labelPop.hidden) placeLabelPop(); });
detail.addEventListener('scroll', () => { if (!labelPop.hidden) placeLabelPop(); }, true);

async function patchThread(t, body, message) {
  const { thread } = await call(`/api/threads/${t.id}`, { method: 'PATCH', body });
  upsert(thread);
  if (message) toast(message);
  renderAll();
}

// ---------- editing your own comment ----------
function stopEdit() {
  hideMentionBox();
  state.editing = null;
  detail.querySelector('.cm-edit')?.remove();
  renderDetail();
}
function startEdit(id) {
  stopEdit();
  state.editing = id;
  renderDetail();
  const box = detail.querySelector('.cm-edit textarea');
  if (!box) return;
  box.style.height = `${Math.min(320, box.scrollHeight + 4)}px`;
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
}
async function saveEdit() {
  const id = state.editing;
  const btn = detail.querySelector('[data-act="edit-save"]');
  if (!id || !btn || btn.disabled) return;
  btn.disabled = true;
  try {
    const { thread } = await call(`/api/comments/${id}`, { method: 'PATCH', body: { body: detail.querySelector('.cm-edit textarea').value } });
    upsert(thread);
    if (state.editing === id) stopEdit();
    renderAll();
    toast('Comment updated');
  } catch (err) { toast(err.message, true); btn.disabled = false; }
}
detail.addEventListener('keydown', (e) => {
  if (e.target.name !== 'edit') return;
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveEdit(); }
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); stopEdit(); }
});

detail.addEventListener('click', async (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  const del = e.target.closest('[data-del]')?.dataset.del;
  const vis = e.target.closest('[data-vis]')?.dataset.vis;
  const unlabel = e.target.closest('[data-unlabel]')?.dataset.unlabel;
  const view = e.target.closest('[data-view]')?.dataset.view;
  const delFile = e.target.closest('[data-delfile]')?.dataset.delfile;
  const unfile = e.target.closest('[data-unfile]')?.dataset.unfile;
  const t = state.threads.find((x) => x.id === state.detailId);
  if (!t) return;
  if (act === 'attach') { detail.querySelector('[data-files]').click(); return; }
  if (e.target.closest('[data-copy-text]')) { copyText(t.suggested_text || ''); toast('New text copied'); return; }
  if (act === 'prev' || act === 'next') { stepThread(act === 'next' ? 1 : -1); return; }
  const editCm = e.target.closest('[data-edit-cm]')?.dataset.editCm;
  if (editCm) { startEdit(editCm); return; }
  if (act === 'edit-cancel') { stopEdit(); return; }
  if (act === 'edit-save') { saveEdit(); return; }
  if (act === 'all-activity') { activity.all = true; detail.querySelector('.dt-activity').outerHTML = activityHtml(t); return; }
  if (act === 'labels') { openLabelPop(e.target.closest('[data-act]')); return; }
  if (view) { openLightbox(t, view); return; }
  if (unfile !== undefined) {
    const [gone] = replyFiles.splice(Number(unfile), 1);
    if (gone?.url) URL.revokeObjectURL(gone.url);
    renderReplyFiles();
    return;
  }
  try {
    if (delFile) {
      if (!confirm('Remove this attachment?')) return;
      const { thread } = await call(`/api/files/${delFile}`, { method: 'DELETE' });
      upsert(thread);
      renderAll();
      return;
    }
    if (act === 'close') closeDetail();
    if (act === 'resolve') {
      const status = t.status === 'resolved' ? 'open' : 'resolved';
      await patchThread(t, { status }, status === 'resolved' ? `#${t.number} resolved` : `#${t.number} reopened`);
    }
    if (act === 'delete') {
      if (!confirm(`Delete comment #${t.number} and all its replies?`)) return;
      await call(`/api/threads/${t.id}`, { method: 'DELETE' });
      state.threads = state.threads.filter((x) => x.id !== t.id);
      closeDetail();
      toast('Thread deleted');
    }
    if (vis && vis !== (t.visibility || 'public')) {
      await patchThread(t, { visibility: vis }, vis === 'private' ? `#${t.number} is now team-only` : `#${t.number} is visible to clients`);
    }
    if (unlabel) await patchThread(t, { labels: t.labels.filter((l) => l !== unlabel) });
    if (del) {
      if (!confirm('Delete this comment?')) return;
      const { thread } = await call(`/api/comments/${del}`, { method: 'DELETE' });
      if (thread) { upsert(thread); renderAll(); }
      else { state.threads = state.threads.filter((x) => x.id !== t.id); closeDetail(); }
    }
  } catch (err) { toast(err.message, true); }
});

detail.addEventListener('change', async (e) => {
  const prop = e.target.dataset.prop;
  const t = state.threads.find((x) => x.id === state.detailId);
  if (!prop || !t) return;
  const value = e.target.value;
  try {
    if (prop === 'status') await patchThread(t, { status: value }, `#${t.number} → ${STATUS[value]}`);
    if (prop === 'priority') await patchThread(t, { priority: value || null }, value ? `#${t.number} → ${PRIORITY[value]} priority` : `#${t.number} priority cleared`);
    if (prop === 'assignee_id') {
      const who = state.team.find((u) => u.id === value)?.name;
      await patchThread(t, { assignee_id: value || null }, who ? `Assigned to ${who}` : 'Unassigned');
    }
  } catch (err) { toast(err.message, true); renderDetail(); }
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
    const threadId = state.detailId;
    const { thread, comment_id: commentId } = await call(`/api/threads/${threadId}/comments`, { method: 'POST', body: { body, ...author } });
    upsert(thread);
    replyDrafts.delete(threadId);
    form.body.value = '';
    const pending = replyFiles.map((f) => f.file);
    clearReplyFiles();
    renderAll();
    if (pending.length && commentId) {
      const latest = await uploadAll(threadId, commentId, pending);
      if (latest) { upsert(latest); renderAll(); }
    }
    [...detail.querySelectorAll('.dt-comments .cm')].at(-1)?.scrollIntoView({ block: 'nearest' }); // the activity log sits below it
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
  if (!filterPanel.hidden) renderFilterOptions();
  syncPins();
}

// ---------- toolbar ----------
function setMode(mode) {
  state.mode = mode;
  document.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  frameWrap.classList.toggle('commenting', mode === 'comment');
  modeHint.classList.toggle('fade', mode !== 'comment');
  if (mode !== 'comment') toFrame({ type: 'tc:draft-close' });
  toFrame({ type: 'tc:mode', mode });
  renderList();
}
document.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));

// The site can be shown at any width. The chosen width decides which device a comment is filed under.
const BP_WIDTH = { tablet: 768, mobile: 390 };
const MIN_W = 240, MAX_W = 3840;
const bpFor = (w) => (!w || w >= 992 ? 'desktop' : w >= 768 ? 'tablet' : 'mobile'); // same cut-offs as Webflow
const stage = $('stage');
const widthInput = $('bp-width');
const preset = $('bp-preset');
const roomFor = () => stage.clientWidth - (window.innerWidth > 860 ? 40 : 0); // leaves space for the drag handles

function layoutFrame() {
  const w = state.width;
  const scale = w ? Math.min(1, roomFor() / w) : 1;
  stage.classList.toggle('has-size', !!w);
  frameWrap.classList.toggle('sized', !!w);
  frameWrap.style.setProperty('--s', scale);
  frameWrap.style.width = w ? `${w * scale}px` : '';
  frame.style.width = w ? `${w}px` : '';
  const shown = w || Math.round(frameWrap.clientWidth);
  if (document.activeElement !== widthInput) widthInput.value = shown;
  widthInput.title = scale < 1 ? `Shown at ${Math.round(scale * 100)}% to fit your screen` : '';
}
function setWidth(w) {
  state.width = w ? Math.round(Math.min(MAX_W, Math.max(MIN_W, w))) : null;
  state.bp = bpFor(state.width);
  document.querySelectorAll('button[data-bp]').forEach((b) => b.classList.toggle('active', b.dataset.bp === state.bp));
  const known = !state.width || [...preset.options].some((o) => o.value === String(state.width));
  preset.value = !known ? 'custom' : String(state.width || '');
  layoutFrame();
}
document.querySelectorAll('button[data-bp]').forEach((b) => b.addEventListener('click', () => setWidth(BP_WIDTH[b.dataset.bp] || null)));
preset.addEventListener('change', () => setWidth(Number(preset.value) || null));
widthInput.addEventListener('focus', () => widthInput.select());
widthInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') widthInput.blur();
  if (e.key === 'Escape') { widthInput.value = ''; widthInput.blur(); }
});
widthInput.addEventListener('blur', () => {
  const n = parseInt(widthInput.value, 10);
  const shown = state.width || Math.round(frameWrap.clientWidth);
  setWidth(n && n !== shown ? n : state.width);
});
document.querySelectorAll('[data-rs]').forEach((h) => h.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  const dir = Number(h.dataset.rs), x0 = e.clientX, w0 = frameWrap.clientWidth;
  // Centred, so each pixel dragged changes the width by two and the edge stays under the pointer.
  const move = (ev) => setWidth(Math.min(roomFor(), w0 + 2 * dir * (ev.clientX - x0)));
  h.setPointerCapture(e.pointerId);
  stage.classList.add('resizing');
  h.addEventListener('pointermove', move);
  h.addEventListener('lostpointercapture', () => { h.removeEventListener('pointermove', move); stage.classList.remove('resizing'); }, { once: true });
}));
new ResizeObserver(layoutFrame).observe(stage);

// Clicking anywhere outside the site closes the new-comment popup too (its text is kept for next time).
document.addEventListener('pointerdown', (e) => {
  if (state.drafting && !e.target.closest?.('dialog')) toFrame({ type: 'tc:draft-close' });
}, true);

$('reload-btn').addEventListener('click', () => toFrame({ type: 'tc:reload' }));
$('sidebar-toggle').addEventListener('click', () => sidebar.classList.toggle('open'));
$('sidebar-close').addEventListener('click', () => sidebar.classList.remove('open'));

// Desktop: hide the sidebar to give the site the full width. Only the button's choice is remembered.
const collapseBtn = $('sidebar-collapse');
const review = sidebar.closest('.review');
function showSidebar(on) {
  review.classList.toggle('no-sidebar', !on);
  const label = on ? 'Hide sidebar' : 'Show sidebar';
  collapseBtn.title = label;
  collapseBtn.setAttribute('aria-label', label);
  collapseBtn.setAttribute('aria-expanded', String(on));
}
showSidebar(!review.classList.contains('no-sidebar'));
collapseBtn.addEventListener('click', () => {
  const on = review.classList.contains('no-sidebar');
  if (!on) {
    closeMenus();
    if (state.selecting) setSelecting(false);
  }
  showSidebar(on);
  try { localStorage.setItem('tc_sidebar', on ? 'shown' : 'hidden'); } catch { /* private mode */ }
});

document.addEventListener('keydown', (e) => {
  const t = e.target;
  if (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
  if (document.querySelector('dialog[open]')) return;
  if (e.key === 'c' || e.key === 'C') setMode(state.mode === 'comment' ? 'browse' : 'comment');
  if (e.key === 'b' || e.key === 'B') setMode('browse');
  if (e.key === '/') { e.preventDefault(); $('search').focus(); }
  if (e.key === 'Escape') {
    if (!filterPanel.hidden || !sortMenu.hidden) closeMenus();
    else if (state.detailId) closeDetail();
    else if (state.selecting) setSelecting(false);
  }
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
loadThreads().then(() => {
  // Links to one comment (copied from the address bar, or from the Excel export): ?comment=12
  const n = Number(new URLSearchParams(location.search).get('comment'));
  const t = n && state.threads.find((x) => x.number === n);
  if (t) openThread(t.id);
  else if (n) toast(`Comment #${n} was deleted`, true);
}).catch((err) => toast(err.message, true));
loadTeam().catch(() => {});

// Light polling keeps everyone in sync without websockets.
setInterval(() => {
  if (document.hidden || state.selecting) return;
  loadThreads().catch(() => {});
}, 20000);

// ---------- finish review (client) ----------
if (!isTeam) {
  const btn = $('finish-btn');
  const dlg = $('finish-dialog');
  const form = $('finish-form');
  const ask = form.querySelector('[data-step="ask"]');
  const done = form.querySelector('[data-step="done"]');
  const SENT_KEY = `tc_finished_${cfg.canvasId}`;
  const lastSent = () => { try { return Number(localStorage.getItem(SENT_KEY)) || 0; } catch { return 0; } };
  const myComments = (name, since) => state.threads.flatMap((t) => t.comments)
    .filter((c) => c.is_guest && c.author_name?.toLowerCase() === name.toLowerCase() && c.created_at > since);
  const syncBtn = () => {
    const g = getGuest();
    const pending = g?.name ? myComments(g.name, lastSent()).length : 0;
    const sent = lastSent() > 0 && pending === 0;
    btn.classList.toggle('sent', sent);
    btn.textContent = sent ? 'Review sent' : 'Finish review';
  };
  btn.addEventListener('click', async () => {
    const g = await askGuest();
    if (!g) return;
    const n = myComments(g.name, lastSent()).length;
    ask.hidden = false;
    done.hidden = true;
    $('finish-error').textContent = '';
    form.querySelector('[type=submit]').disabled = n === 0;
    $('finish-summary').textContent = n
      ? `You've left ${n} comment${n === 1 ? '' : 's'}${lastSent() ? ' since your last review' : ''}. The team will get one summary of them.`
      : 'You haven\'t left any new comments yet. Switch to Comment mode and click on the page to add one.';
    dlg.showModal();
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const g = getGuest();
    if (!g?.name) return;
    const submit = form.querySelector('[type=submit]');
    submit.disabled = true;
    try {
      const { round } = await call(`/api/canvases/${cfg.canvasId}/finish`, {
        method: 'POST',
        body: { author_name: g.name, author_email: g.email || '', message: form.message.value.trim() },
      });
      try { localStorage.setItem(SENT_KEY, String(round.created_at)); } catch { /* private mode */ }
      form.message.value = '';
      ask.hidden = true;
      done.hidden = false;
      syncBtn();
    } catch (err) {
      $('finish-error').textContent = err.message;
    }
    submit.disabled = false;
  });
  syncBtn();
  setInterval(syncBtn, 5000);
}

// ---------- finished reviews (team) ----------
if (isTeam) {
  const btn = $('reviews-btn');
  const dlg = $('reviews-dialog');
  const box = $('reviews-list');
  let rounds = [];
  const render = () => {
    const unseen = rounds.filter((r) => !r.seen_at).length;
    btn.hidden = rounds.length === 0;
    $('reviews-count').textContent = unseen ? String(unseen) : '';
    btn.title = unseen ? `${unseen} new finished review${unseen === 1 ? '' : 's'}` : 'Finished client reviews';
    box.innerHTML = rounds.length ? rounds.map((r) => `
      <article class="rd-round ${r.seen_at ? '' : 'new'}">
        <div class="rd-meta">
          <span class="cm-av">${esc(initials(r.guest_name))}</span>
          <b>${esc(r.guest_name)}</b><span class="guest-tag">Client</span>
          <span>${r.comment_count} comment${r.comment_count === 1 ? '' : 's'}</span>
          <time title="${esc(new Date(r.created_at).toLocaleString())}">${timeAgo(r.created_at)}</time>
          <span class="grow"></span>
          ${r.seen_at ? '' : `<span class="rd-new">New</span><button class="btn btn-ghost btn-sm" type="button" data-seen="${esc(r.id)}">Mark as seen</button>`}
        </div>
        ${r.message ? `<p class="rd-msg">${esc(r.message)}</p>` : ''}
        <div class="rd-items">${r.comments.map((c) => `
          <button class="rd-item" type="button" data-goto="${esc(c.thread_id)}">
            <span class="th-num n-${esc(c.status)}">${c.number}</span>
            <span>${c.kind === 'text' && c.original_text && c.body === '' ? `<span class="th-diff"><del>${esc(c.original_text)}</del> <ins>${esc(c.suggested_text || 'remove')}</ins></span>` : esc(c.body)} <small>${esc(c.page_path)}</small></span>
          </button>`).join('') || '<p class="rd-empty">These comments were deleted.</p>'}</div>
      </article>`).join('') : '<p class="rd-empty">No finished reviews yet. When a client clicks “Finish review” on the share link, it shows up here.</p>';
  };
  const load = async () => {
    try { ({ rounds } = await call(`/api/canvases/${cfg.canvasId}/rounds`)); render(); } catch { /* offline */ }
  };
  btn.addEventListener('click', () => { render(); dlg.showModal(); });
  box.addEventListener('click', async (e) => {
    const seen = e.target.closest('[data-seen]')?.dataset.seen;
    const go = e.target.closest('[data-goto]')?.dataset.goto;
    if (seen) {
      try {
        await call(`/api/rounds/${seen}`, { method: 'PATCH', body: { seen: true } });
        const r = rounds.find((x) => x.id === seen);
        if (r) r.seen_at = Date.now();
        render();
      } catch (err) { toast(err.message, true); }
    }
    if (go) {
      dlg.close();
      if (state.threads.some((t) => t.id === go)) openThread(go);
      else toast('That comment is hidden by your filters or was deleted', true);
    }
  });
  load().then(() => {
    if (new URLSearchParams(location.search).get('round') && rounds.length) dlg.showModal();
  });
  setInterval(load, 60000);
}
