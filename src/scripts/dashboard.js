import { api, esc, timeAgo, toast, copyText } from './ui.js';

const grid = document.getElementById('grid');
const empty = document.getElementById('empty');
const search = document.getElementById('search');
const newDialog = document.getElementById('new-dialog');
const newForm = document.getElementById('new-form');
const editDialog = document.getElementById('edit-dialog');
const editForm = document.getElementById('edit-form');

const folderBox = document.getElementById('folders');
const crumbs = document.getElementById('crumbs');
const looseHead = document.getElementById('loose-head');
const folderDialog = document.getElementById('folder-dialog');
const folderForm = document.getElementById('folder-form');
const FOLDER = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';

let folders = [];
let folderId = new URLSearchParams(location.search).get('folder'); // the open project folder, or null
let editingFolder = null;
let canvases = [];
let tab = 'active';
let editing = null;

async function load() {
  try {
    const data = await api('/api/canvases');
    canvases = data.canvases;
    folders = data.folders;
    if (folderId && !folderById(folderId)) goFolder(null, true); // deleted, or an old link
    render();
  } catch (err) {
    grid.innerHTML = `<p class="form-error">${esc(err.message)}</p>`;
  }
}

function host(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
}

const folderById = (id) => folders.find((f) => f.id === id);

function goFolder(id, replace = false) {
  folderId = id;
  history[replace ? 'replaceState' : 'pushState'](null, '', id ? `?folder=${encodeURIComponent(id)}` : location.pathname);
}
window.addEventListener('popstate', () => {
  folderId = new URLSearchParams(location.search).get('folder');
  render();
});

/** Folder tiles on the main view, breadcrumb inside a folder. Archived and search results stay one flat list. */
function renderFolders(q) {
  const open = folderById(folderId);
  crumbs.hidden = !open;
  if (open) {
    crumbs.innerHTML = `<a href="/app" data-root>All projects</a><span aria-hidden="true">/</span><strong>${FOLDER}${esc(open.name)}</strong>
      <button class="btn btn-ghost btn-sm" type="button" data-folder-edit="${esc(open.id)}">Rename or delete</button>`;
  }
  const shown = open || tab === 'archived' ? [] : folders.filter((f) => !q || f.name.toLowerCase().includes(q));
  folderBox.hidden = !shown.length;
  folderBox.innerHTML = shown.map((f) => {
    const inside = canvases.filter((c) => c.folder_id === f.id && !c.archived);
    const openCount = inside.reduce((n, c) => n + c.open_count, 0);
    return `<a class="card folder-card" href="?folder=${encodeURIComponent(f.id)}" data-folder="${esc(f.id)}">
      <span class="folder-ic">${FOLDER}</span>
      <span class="folder-txt"><b>${esc(f.name)}</b><small>${inside.length} canvas${inside.length === 1 ? '' : 'es'} · ${openCount} open</small></span>
    </a>`;
  }).join('');
  return shown.length;
}

function render() {
  const q = search.value.trim().toLowerCase();
  const folderCount = renderFolders(q);
  const root = !folderId && tab === 'active' && !q;
  const list = canvases.filter((c) =>
    (tab === 'archived' ? c.archived : !c.archived) &&
    (folderId ? c.folder_id === folderId : !root || !c.folder_id) &&
    (!q || c.name.toLowerCase().includes(q) || c.url.toLowerCase().includes(q))
  );
  looseHead.hidden = !(root && folderCount && list.length);
  empty.hidden = !(root && !folderCount && !list.length);
  if (!list.length) {
    grid.innerHTML = empty.hidden ? emptyText(q, folderCount) : '';
    return;
  }
  grid.innerHTML = list.map((c) => {
    const origin = (() => { try { return new URL(c.url).origin; } catch { return ''; } })();
    return `
    <a class="card canvas-card" data-canvas="${esc(c.id)}" href="/app/c/${esc(c.id)}">
      <div class="cc-top">
        <div class="cc-icon">${esc(host(c.url)[0] || '?').toUpperCase()}${origin ? `<img src="${esc(origin)}/favicon.ico" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" onload="this.parentNode.firstChild.remove()">` : ''}</div>
        <div class="cc-title"><h3>${esc(c.name)}</h3><p>${esc(host(c.url))}</p></div>
      </div>
      <div class="cc-stats">
        <span class="badge badge-green">${c.open_count} open</span>
        <span class="badge">${c.resolved_count} resolved</span>
        ${c.new_reviews ? `<span class="badge badge-review" title="A client finished their review">${c.new_reviews} review${c.new_reviews === 1 ? '' : 's'} finished</span>` : ''}
        ${!folderId && folderById(c.folder_id) ? `<span class="badge" title="Project folder">${esc(folderById(c.folder_id).name)}</span>` : ''}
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

function emptyText(q, folderCount) {
  if (q) return folderCount ? '' : '<p class="muted">Nothing matches your search.</p>';
  if (tab === 'archived') return '<p class="muted">No archived canvases.</p>';
  if (folderId) return '<p class="muted">This folder is empty. Create a canvas here, or move one in from its settings (⋯).</p>';
  return '';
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
    fillFolders(editForm, c.folder_id, c.team);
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
  fillFolders(newForm, folderId);
  document.getElementById('new-error').textContent = '';
  newDialog.showModal();
  newForm.url.focus();
}
/** Project choices for a form, plus "New folder…" which reveals a name box. */
function fillFolders(form, current, team) {
  const opts = folders.filter((f) => team === undefined || !!f.team === !!team);
  form.folder_id.innerHTML = `<option value="">No folder</option>${opts.map((f) => `<option value="${esc(f.id)}">${esc(f.name)}</option>`).join('')}<option value="__new">+ New folder…</option>`;
  form.folder_id.value = opts.some((f) => f.id === current) ? current : '';
  form.folder_new.value = '';
  syncNewFolder(form);
}
function syncNewFolder(form) {
  const on = form.folder_id.value === '__new';
  form.folder_new.hidden = !on;
  if (on) form.folder_new.focus();
}
[newForm, editForm].forEach((f) => f.folder_id.addEventListener('change', () => syncNewFolder(f)));

/** The folder id chosen in a form, creating the folder first when "New folder…" is picked. */
async function chosenFolder(form) {
  if (form.folder_id.value !== '__new') return form.folder_id.value || null;
  const { folder } = await api('/api/folders', { method: 'POST', body: { name: form.folder_new.value } });
  addFolder(folder);
  // If the next step fails, a retry uses this folder instead of making it twice.
  fillFolders(form, folder.id);
  return folder.id;
}
function addFolder(folder) {
  folders.push(folder);
  folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

// ---------- folders ----------
folderBox.addEventListener('click', (e) => {
  const tile = e.target.closest('[data-folder]');
  if (!tile || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  search.value = '';
  goFolder(tile.dataset.folder);
  render();
});
crumbs.addEventListener('click', (e) => {
  if (e.target.closest('[data-root]') && !e.ctrlKey && !e.metaKey) { e.preventDefault(); goFolder(null); render(); }
  if (e.target.closest('[data-folder-edit]')) openFolderDialog(folderById(folderId));
});
document.getElementById('new-folder-btn').addEventListener('click', () => openFolderDialog(null));

// Drag a canvas onto a folder to move it there.
let dragged = null;
grid.addEventListener('dragstart', (e) => {
  dragged = e.target.closest('[data-canvas]')?.dataset.canvas || null;
  if (dragged) e.dataTransfer.effectAllowed = 'move';
});
grid.addEventListener('dragend', () => { dragged = null; });
folderBox.addEventListener('dragover', (e) => {
  const tile = dragged && e.target.closest('[data-folder]');
  if (tile) { e.preventDefault(); tile.classList.add('drop'); }
});
folderBox.addEventListener('dragleave', (e) => {
  const tile = e.target.closest('[data-folder]');
  if (tile && !tile.contains(e.relatedTarget)) tile.classList.remove('drop');
});
folderBox.addEventListener('drop', async (e) => {
  const tile = e.target.closest('[data-folder]');
  const c = canvases.find((x) => x.id === dragged);
  if (!tile || !c) return;
  e.preventDefault();
  tile.classList.remove('drop');
  try {
    await api(`/api/canvases/${c.id}`, { method: 'PATCH', body: { folder_id: tile.dataset.folder } });
    c.folder_id = tile.dataset.folder;
    render();
    toast(`Moved to ${folderById(c.folder_id).name}`);
  } catch (err) { toast(err.message, true); }
});

function openFolderDialog(f) {
  editingFolder = f;
  folderForm.name.value = f ? f.name : '';
  document.getElementById('folder-title').textContent = f ? 'Folder settings' : 'New project folder';
  document.getElementById('folder-save').textContent = f ? 'Save' : 'Create folder';
  document.getElementById('folder-delete').hidden = !f;
  document.getElementById('folder-error').textContent = '';
  folderDialog.showModal();
}
folderForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const body = { name: folderForm.name.value };
    if (editingFolder) {
      const { folder } = await api(`/api/folders/${editingFolder.id}`, { method: 'PATCH', body });
      folders = folders.filter((f) => f.id !== folder.id);
      addFolder(folder);
      toast('Folder renamed');
    } else {
      addFolder((await api('/api/folders', { method: 'POST', body })).folder);
      toast('Folder created');
    }
    folderDialog.close();
    render();
  } catch (err) { document.getElementById('folder-error').textContent = err.message; }
});
document.getElementById('folder-delete').addEventListener('click', async () => {
  if (!editingFolder || !confirm(`Delete the folder “${editingFolder.name}”? Its canvases are kept and move back to the main list.`)) return;
  try {
    await api(`/api/folders/${editingFolder.id}`, { method: 'DELETE' });
    folders = folders.filter((f) => f.id !== editingFolder.id);
    canvases.forEach((c) => { if (c.folder_id === editingFolder.id) c.folder_id = null; });
    folderDialog.close();
    goFolder(null, true);
    render();
    toast('Folder deleted, canvases kept');
  } catch (err) { document.getElementById('folder-error').textContent = err.message; }
});

document.getElementById('new-btn').addEventListener('click', openNew);
document.getElementById('empty-new').addEventListener('click', openNew);
document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));

newForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = newForm.querySelector('[type=submit]');
  btn.disabled = true;
  try {
    const folder_id = await chosenFolder(newForm);
    const { canvas } = await api('/api/canvases', { method: 'POST', body: { name: newForm.name.value, url: newForm.url.value, folder_id } });
    location.href = `/app/c/${canvas.id}`;
  } catch (err) {
    document.getElementById('new-error').textContent = err.message;
    btn.disabled = false;
  }
});

editForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const folder_id = await chosenFolder(editForm);
    const { canvas } = await api(`/api/canvases/${editing.id}`, { method: 'PATCH', body: { name: editForm.name.value, url: editForm.url.value, folder_id } });
    Object.assign(editing, { name: canvas.name, url: canvas.url, folder_id: canvas.folder_id });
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
