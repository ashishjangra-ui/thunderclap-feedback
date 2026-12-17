import { api, esc, timeAgo, toast, copyText } from './ui.js';

const grid = document.getElementById('grid');
const empty = document.getElementById('empty');
const search = document.getElementById('search');
const newDialog = document.getElementById('new-dialog');
const newForm = document.getElementById('new-form');
const editDialog = document.getElementById('edit-dialog');
const editForm = document.getElementById('edit-form');

let canvases = [];
let tab = 'active';
let editing = null;

async function load() {
  try {
    const data = await api('/api/canvases');
    canvases = data.canvases;
    render();
  } catch (err) {
    grid.innerHTML = `<p class="form-error">${esc(err.message)}</p>`;
  }
}

function host(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
}

function render() {
  const q = search.value.trim().toLowerCase();
  const list = canvases.filter((c) =>
    (tab === 'archived' ? c.archived : !c.archived) &&
    (!q || c.name.toLowerCase().includes(q) || c.url.toLowerCase().includes(q))
  );
  empty.hidden = !(list.length === 0 && tab === 'active' && !q && canvases.filter((c) => !c.archived).length === 0);
  if (!list.length) {
    grid.innerHTML = empty.hidden ? `<p class="muted">${q ? 'No canvases match your search.' : 'No archived canvases.'}</p>` : '';
    return;
  }
  grid.innerHTML = list.map((c) => {
    const origin = (() => { try { return new URL(c.url).origin; } catch { return ''; } })();
    return `
    <a class="card canvas-card" href="/app/c/${esc(c.id)}">
      <div class="cc-top">
        <div class="cc-icon">${esc(host(c.url)[0] || '?').toUpperCase()}${origin ? `<img src="${esc(origin)}/favicon.ico" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" onload="this.parentNode.firstChild.remove()">` : ''}</div>
        <div class="cc-title"><h3>${esc(c.name)}</h3><p>${esc(host(c.url))}</p></div>
      </div>
      <div class="cc-stats">
        <span class="badge badge-green">${c.open_count} open</span>
        <span class="badge">${c.resolved_count} resolved</span>
        ${c.new_reviews ? `<span class="badge badge-review" title="A client finished their review">${c.new_reviews} review${c.new_reviews === 1 ? '' : 's'} finished</span>` : ''}
        ${c.share_enabled ? '' : '<span class="badge">Sharing off</span>'}
      </div>
      <div class="cc-foot">
        <span>${c.last_activity ? 'Active ' + timeAgo(c.last_activity) : 'Created ' + timeAgo(c.created_at)}</span>
        <span class="cc-actions">
          <button class="btn btn-ghost btn-sm" data-act="share" data-id="${esc(c.id)}" type="button" title="Copy client share link">Share</button>
          <button class="btn btn-ghost btn-sm" data-act="archive" data-id="${esc(c.id)}" type="button">${c.archived ? 'Restore' : 'Archive'}</button>
          <button class="btn btn-ghost btn-sm" data-act="edit" data-id="${esc(c.id)}" type="button" aria-label="Settings"><svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg></button>
        </span>
      </div>
    </a>`;
  }).join('');
}

grid.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  e.preventDefault();
  const c = canvases.find((x) => x.id === btn.dataset.id);
  if (!c) return;
  if (btn.dataset.act === 'share') {
    if (!c.share_enabled) return toast('Sharing is turned off for this canvas', true);
    await copyText(`${location.origin}/s/${c.share_token}`);
    toast('Client link copied');
  }
  if (btn.dataset.act === 'archive') {
    try {
      await api(`/api/canvases/${c.id}`, { method: 'PATCH', body: { archived: !c.archived } });
      c.archived = c.archived ? 0 : 1;
      render();
      toast(c.archived ? 'Canvas archived' : 'Canvas restored');
    } catch (err) { toast(err.message, true); }
  }
  if (btn.dataset.act === 'edit') {
    editing = c;
    editForm.name.value = c.name;
    editForm.url.value = c.url;
    document.getElementById('edit-error').textContent = '';
    editDialog.showModal();
  }
});

document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => {
  tab = t.dataset.tab;
  document.querySelectorAll('.tab').forEach((x) => {
    x.classList.toggle('active', x === t);
    x.setAttribute('aria-selected', String(x === t));
  });
  render();
}));
search.addEventListener('input', render);

function openNew() {
  newForm.reset();
  document.getElementById('new-error').textContent = '';
  newDialog.showModal();
  newForm.url.focus();
}
document.getElementById('new-btn').addEventListener('click', openNew);
document.getElementById('empty-new').addEventListener('click', openNew);
document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));

newForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = newForm.querySelector('[type=submit]');
  btn.disabled = true;
  try {
    const { canvas } = await api('/api/canvases', { method: 'POST', body: Object.fromEntries(new FormData(newForm)) });
    location.href = `/app/c/${canvas.id}`;
  } catch (err) {
    document.getElementById('new-error').textContent = err.message;
    btn.disabled = false;
  }
});

editForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const { canvas } = await api(`/api/canvases/${editing.id}`, { method: 'PATCH', body: Object.fromEntries(new FormData(editForm)) });
    Object.assign(editing, { name: canvas.name, url: canvas.url });
    editDialog.close();
    render();
    toast('Saved');
  } catch (err) {
    document.getElementById('edit-error').textContent = err.message;
  }
});

document.getElementById('delete-btn').addEventListener('click', async () => {
  if (!editing || !confirm(`Delete “${editing.name}” and all of its comments? This cannot be undone.`)) return;
  try {
    await api(`/api/canvases/${editing.id}`, { method: 'DELETE' });
    canvases = canvases.filter((c) => c.id !== editing.id);
    editDialog.close();
    render();
    toast('Canvas deleted');
  } catch (err) { toast(err.message, true); }
});

load();
