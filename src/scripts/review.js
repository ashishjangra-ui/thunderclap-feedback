// Review workspace: drives the proxied site iframe (via postMessage to overlay.js)
// and the comment sidebar (search, status chips, sort, filters, bulk selection, detail).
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
const filterPanel = $('filter-panel');

const STATUS = {
  open: 'Active',
  in_progress: 'In Progress',
  in_review: 'In Review',
  resolved: 'Resolved',
};
const STATUS_KEYS = Object.keys(STATUS);
const SORTS = { newest: 'Newest first', oldest: 'Oldest first', page: 'By page', number: 'By number' };
const BP_LABEL = { desktop: 'Desktop', tablet: 'Tablet', mobile: 'Mobile' };
const EMPTY_FILTERS = {
  unread: false, read: false, private: false, public: false, team: false, client: false,
  by: '', mention: '', assignee: '', time: '', from: '', to: '', label: '', page: '', device: '',
};

// View preferences survive reloads (per canvas, per browser).
const PREF_KEY = `tc_view_${cfg.canvasId}`;
function loadPrefs() {
  try { return JSON.parse(localStorage.getItem(PREF_KEY)) || {}; } catch { return {}; }
}
const prefs = loadPrefs();

const state = {
  threads: [],
  team: [],
  path: normPath(new URL(cfg.url).pathname),
  mode: 'comment',
  bp: 'desktop',
  statuses: new Set(Array.isArray(prefs.statuses) ? prefs.statuses.filter((s) => STATUS[s]) : ['open', 'in_progress', 'in_review']),
  sort: SORTS[prefs.sort] ? prefs.sort : 'newest',
  pageOnly: !!prefs.pageOnly,
  search: '',
  filters: { ...EMPTY_FILTERS },
  collapsed: new Set(),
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
    localStorage.setItem(PREF_KEY, JSON.stringify({ statuses: [...state.statuses], sort: state.sort, pageOnly: state.pageOnly }));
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

async function loadThreads() {
  const { threads } = await call(`/api/canvases/${cfg.canvasId}/threads`);
  state.threads = threads;
  renderAll();
}
async function loadTeam() {
  if (!isTeam) return;
  const { team } = await call('/api/team');
  state.team = team;
  renderFilterOptions();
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
    if (!state.statuses.has('open')) { state.statuses.add('open'); savePrefs(); }
    state.activeId = thread.id;
    renderAll();
    list.querySelector(`[data-id="${CSS.escape(thread.id)}"]`)?.scrollIntoView({ block: 'nearest' });
    toast(`Comment #${thread.number} posted`);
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
    const hay = `#${t.number} ${t.page_path} ${t.labels.join(' ')} ${t.comments.map((c) => `${c.author_name} ${c.body}`).join(' ')}`.toLowerCase();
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
  if (f.device && (t.breakpoint || 'desktop') !== f.device) return false;
  return true;
}

function sortThreads(arr) {
  const by = {
    newest: (a, b) => b.created_at - a.created_at,
    oldest: (a, b) => a.created_at - b.created_at,
    number: (a, b) => a.number - b.number,
    page: (a, b) => (a.page_path === b.page_path ? b.created_at - a.created_at : a.page_path === '/' ? -1 : b.page_path === '/' ? 1 : a.page_path.localeCompare(b.page_path)),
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
  for (const k of ['by', 'mention', 'assignee', 'time', 'label', 'page', 'device']) if (f[k]) n++;
  return n;
}

// ---------- list ----------
const LOCK = '<span class="ic-private" title="Private: team only"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg></span>';

function shortDate(ts) {
  const d = new Date(ts);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return Date.now() - ts < DAY ? timeAgo(ts) : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

function itemHtml(t, showPage) {
  const first = firstOf(t);
  const replies = t.comments.length - 1;
  const sel = state.selected.has(t.id);
  const classes = ['th-item', t.id === state.activeId && 'active', isUnread(t) && 'unread', sel && 'selected'].filter(Boolean).join(' ');
  return `<div class="${classes}" data-id="${esc(t.id)}" role="button" tabindex="0">
    <input class="th-check" type="checkbox" ${sel ? 'checked' : ''} tabindex="-1" aria-label="Select comment ${t.number}" />
    <span class="th-num n-${esc(t.status)}">${t.number}</span>
    <span class="th-main">
      <span class="th-meta"><b>${esc(first.author_name || 'Unknown')}</b>${first.is_guest ? '<span class="guest-tag">Client</span>' : ''}
        <time title="${esc(new Date(t.created_at).toLocaleString())}">${shortDate(t.created_at)}</time>
        <span class="end">${t.visibility === 'private' ? LOCK : ''}${t.assignee_name ? `<span class="assignee" title="Assigned to ${esc(t.assignee_name)}">${esc(initials(t.assignee_name))}</span>` : ''}</span>
      </span>
      <span class="th-body">${esc(first.body || '')}</span>
      <span class="th-sub">
        <span class="st-tag"><i class="st-dot s-${esc(t.status)}"></i>${STATUS[t.status] || t.status}</span>
        <span>${BP_LABEL[t.breakpoint] || 'Desktop'}</span>
        ${replies > 0 ? `<span>${replies} repl${replies === 1 ? 'y' : 'ies'}</span>` : ''}
        ${t.labels.map((l) => `<span class="lbl">${esc(l)}</span>`).join('')}
        ${showPage ? `<span class="mono" title="${esc(t.page_path)}">${esc(t.page_path)}</span>` : ''}
      </span>
    </span>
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
  $('total-count').textContent = state.threads.length;
  $('count-badge').textContent = state.threads.filter((t) => t.status !== 'resolved').length;
  const fc = activeFilterCount();
  $('filter-count').hidden = !fc;
  $('filter-count').textContent = fc;
  $('sort-label').textContent = SORTS[state.sort];
  $('page-only').checked = state.pageOnly;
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

  if (state.sort === 'page') {
    const groups = new Map();
    for (const t of items) {
      if (!groups.has(t.page_path)) groups.set(t.page_path, []);
      groups.get(t.page_path).push(t);
    }
    list.innerHTML = [...groups].map(([page, arr]) => {
      const closed = state.collapsed.has(page);
      return `<button class="grp ${closed ? 'collapsed' : ''}" data-group="${esc(page)}" type="button"><span class="caret">▼</span>${esc(pageName(page))}<span class="n">${arr.length}</span></button>
        ${closed ? '' : arr.map((t) => itemHtml(t, false)).join('')}`;
    }).join('');
  } else {
    list.innerHTML = items.map((t) => itemHtml(t, !state.pageOnly)).join('');
  }
  renderBulk(items);
}

function visibleIds() { return filtered().map((t) => t.id); }

list.addEventListener('click', (e) => {
  const grp = e.target.closest('.grp');
  if (grp) {
    const p = grp.dataset.group;
    state.collapsed.has(p) ? state.collapsed.delete(p) : state.collapsed.add(p);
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
  searchTimer = setTimeout(() => { state.search = e.target.value.trim().toLowerCase(); renderAll(); }, 120);
});
$('page-only').addEventListener('change', (e) => { state.pageOnly = e.target.checked; savePrefs(); renderList(); });

const sortBtn = $('sort-btn');
const sortMenu = $('sort-menu');
function closeMenus(except) {
  if (except !== 'sort') { sortMenu.hidden = true; sortBtn.setAttribute('aria-expanded', 'false'); }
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
  set('page', option('', 'All pages', f.page) + pages.map((p) => option(p, pageName(p), f.page)).join(''));
  filterPanel.querySelectorAll('input[type=checkbox][data-f]').forEach((i) => { i.checked = !!f[i.dataset.f]; });
  filterPanel.querySelectorAll('select[data-f="time"], select[data-f="device"], input[type=date][data-f]').forEach((i) => { i.value = f[i.dataset.f] || ''; });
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
  el.innerHTML = option('', 'Assign to…', cur) + option('__none', 'Unassign', cur) + state.team.map((u) => option(u.id, u.name, cur)).join('');
}

function renderBulk(items) {
  if (!isTeam) return;
  const bulk = $('bulk');
  bulk.hidden = !state.selecting;
  $('select-btn').setAttribute('aria-pressed', String(state.selecting));
  if (!state.selecting) return;
  const total = items.length;
  const n = state.selected.size;
  const all = $('bulk-all');
  all.checked = total > 0 && n === total;
  all.indeterminate = n > 0 && n < total;
  all.disabled = total === 0;
  $('bulk-total').textContent = `(${total})`;
  $('bulk-count').textContent = `${n} selected`;
  const anyChange = ['bulk-status', 'bulk-assign', 'bulk-vis', 'bulk-read'].some((id) => $(id).value);
  $('bulk-apply').disabled = !n || !anyChange;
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
  if (on) { closeDetail(); renderAssignOptions(); }
  renderList();
}

if (isTeam) {
  $('select-btn').addEventListener('click', () => setSelecting(!state.selecting));
  $('bulk-close').addEventListener('click', () => setSelecting(false));
  $('bulk-all').addEventListener('change', (e) => {
    // "Select all" = every comment left after status, search, page and filters.
    state.selected = e.target.checked ? new Set(visibleIds()) : new Set();
    renderList();
  });
  ['bulk-status', 'bulk-assign', 'bulk-vis', 'bulk-read'].forEach((id) => $(id).addEventListener('change', () => renderBulk(filtered())));

  $('bulk-apply').addEventListener('click', async () => {
    const ids = [...state.selected];
    const body = { ids };
    if ($('bulk-status').value) body.status = $('bulk-status').value;
    const a = $('bulk-assign').value;
    if (a) body.assignee_id = a === '__none' ? null : a;
    if ($('bulk-vis').value) body.visibility = $('bulk-vis').value;
    if ($('bulk-read').value) body.read = $('bulk-read').value === 'read';
    const btn = $('bulk-apply');
    btn.disabled = true;
    try {
      const { threads } = await call(`/api/canvases/${cfg.canvasId}/bulk`, { method: 'POST', body });
      state.threads = threads;
      ['bulk-status', 'bulk-assign', 'bulk-vis', 'bulk-read'].forEach((id) => { $(id).value = ''; });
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

// ---------- detail ----------
function markRead(t) {
  if (!isTeam || !isUnread(t)) return;
  t.read_at = Date.now();
  call(`/api/threads/${t.id}/read`, { method: 'POST' }).then((r) => { if (r.read_at) t.read_at = r.read_at; }).catch(() => {});
}

function openThread(id, { fromPin = false } = {}) {
  const t = state.threads.find((x) => x.id === id);
  if (!t) return;
  if (state.selecting) setSelecting(false);
  state.activeId = id;
  state.detailId = id;
  sidebar.classList.add('open');
  markRead(t);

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
  if (!state.detailId && !state.activeId) return;
  state.detailId = null;
  state.activeId = null;
  detail.hidden = true;
  toFrame({ type: 'tc:active', id: null });
  syncPins();
  renderList();
}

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
    ${t.labels.length ? `<span>Labels</span><span class="dt-labels">${t.labels.map((l) => `<span class="lbl">${esc(l)}</span>`).join('')}</span>` : ''}</div>`;
  return `<div class="dt-props">
    <span>Status</span>
    <select class="select" data-prop="status">${STATUS_KEYS.map((k) => option(k, STATUS[k], t.status)).join('')}</select>
    <span>Assignee</span>
    <select class="select" data-prop="assignee_id">${option('', 'Unassigned', t.assignee_id || '')}${state.team.map((u) => option(u.id, u.name, t.assignee_id || '')).join('')}</select>
    <span>Visibility</span>
    <span class="vis-toggle" role="group" aria-label="Visibility">
      <button type="button" data-vis="public" class="${t.visibility !== 'private' ? 'on' : ''}">Public</button>
      <button type="button" data-vis="private" class="${t.visibility === 'private' ? 'on' : ''}">Private</button>
    </span>
    <span>Labels</span>
    <span class="dt-labels">${t.labels.map((l) => `<span class="lbl">${esc(l)}<button type="button" data-unlabel="${esc(l)}" aria-label="Remove label ${esc(l)}">✕</button></span>`).join('')}
      <input data-addlabel placeholder="+ Add label" maxlength="30" list="label-suggest" />
    </span>
  </div>`;
}

function renderDetail(fresh = false) {
  const t = state.threads.find((x) => x.id === state.detailId);
  if (!t) { detail.hidden = true; return; }
  detail.hidden = false;

  if (fresh || !detail.querySelector('.dt-comments')) {
    detail.innerHTML = `
      <div class="dt-head">
        <button class="btn btn-ghost btn-sm" data-act="close" type="button" aria-label="Back">←</button>
        <span class="th-num n-${esc(t.status)}" data-num>${t.number}</span>
        <span class="grow"><strong>Comment #${t.number}</strong><span class="mono">${esc(t.page_path)} · ${BP_LABEL[t.breakpoint] || 'Desktop'}</span></span>
        ${isTeam ? `<button class="resolve-btn" data-act="resolve" type="button"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="m7.8 12.3 2.9 2.9 5.5-5.7"/></svg></button>
        <button class="btn btn-ghost btn-sm icon-btn" data-act="delete" type="button" title="Delete thread" aria-label="Delete thread"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6"/></svg></button>` : ''}
      </div>
      <div data-props></div>
      <div class="dt-comments"></div>
      <form class="dt-reply">
        <textarea class="textarea" name="body" placeholder="Reply… use @name to mention" maxlength="5000" required></textarea>
        <div class="dt-reply-row"><span class="hint">Ctrl + Enter to send</span><button class="btn btn-primary btn-sm" type="submit">Reply</button></div>
      </form>
      <datalist id="label-suggest"></datalist>`;
  }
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
  // Keep a half-typed label while re-rendering.
  const typing = detail.querySelector('[data-addlabel]');
  const typed = typing && document.activeElement === typing ? typing.value : null;
  detail.querySelector('[data-props]').innerHTML = propsHtml(t);
  if (typed !== null) { const i = detail.querySelector('[data-addlabel]'); i.value = typed; i.focus(); }
  const dl = detail.querySelector('#label-suggest');
  if (dl) dl.innerHTML = [...new Set(['Bug', 'Copy', 'Design', 'Content', 'Dev', 'SEO', ...state.threads.flatMap((x) => x.labels)])]
    .filter((l) => !t.labels.includes(l)).map((l) => `<option value="${esc(l)}">`).join('');

  detail.querySelector('.dt-comments').innerHTML = t.comments.map((c) => `
    <div class="cm ${c.is_guest ? 'guest' : ''}">
      <span class="cm-av">${esc(initials(c.author_name))}</span>
      <div>
        <div class="cm-head"><b>${esc(c.author_name)}</b>${c.is_guest ? '<span class="guest-tag">Client</span>' : ''}<time datetime="${new Date(c.created_at).toISOString()}" title="${new Date(c.created_at).toLocaleString()}">${timeAgo(c.created_at)}</time>
          ${isTeam ? `<button class="cm-del" data-del="${esc(c.id)}" type="button">Delete</button>` : ''}</div>
        <div class="cm-body">${withMentions(c.body)}</div>
      </div>
    </div>`).join('');
}

async function patchThread(t, body, message) {
  const { thread } = await call(`/api/threads/${t.id}`, { method: 'PATCH', body });
  upsert(thread);
  if (message) toast(message);
  renderAll();
}

detail.addEventListener('click', async (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  const del = e.target.closest('[data-del]')?.dataset.del;
  const vis = e.target.closest('[data-vis]')?.dataset.vis;
  const unlabel = e.target.closest('[data-unlabel]')?.dataset.unlabel;
  const t = state.threads.find((x) => x.id === state.detailId);
  if (!t) return;
  try {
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
    if (prop === 'assignee_id') {
      const who = state.team.find((u) => u.id === value)?.name;
      await patchThread(t, { assignee_id: value || null }, who ? `Assigned to ${who}` : 'Unassigned');
    }
  } catch (err) { toast(err.message, true); renderDetail(); }
});

async function addLabel(input) {
  const t = state.threads.find((x) => x.id === state.detailId);
  const label = input.value.trim();
  if (!t || !label) return;
  input.value = '';
  if (t.labels.includes(label)) return;
  try { await patchThread(t, { labels: [...t.labels, label] }); }
  catch (err) { toast(err.message, true); }
}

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
  if (e.target.matches('[data-addlabel]') && e.key === 'Enter') {
    e.preventDefault();
    addLabel(e.target);
  }
});
detail.addEventListener('focusout', (e) => {
  if (e.target.matches('[data-addlabel]') && e.target.value.trim()) addLabel(e.target);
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

$('reload-btn').addEventListener('click', () => toFrame({ type: 'tc:reload' }));
$('sidebar-toggle').addEventListener('click', () => sidebar.classList.toggle('open'));
$('sidebar-close').addEventListener('click', () => sidebar.classList.remove('open'));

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
loadThreads().catch((err) => toast(err.message, true));
loadTeam().catch(() => {});

// Light polling keeps everyone in sync without websockets.
setInterval(() => {
  if (document.hidden || state.selecting) return;
  loadThreads().catch(() => {});
}, 20000);
