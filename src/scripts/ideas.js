import { api, esc, timeAgo, toast, initials } from './ui.js';

const STATUS = [
  ['new', 'New'],
  ['planned', 'Planned'],
  ['in_progress', 'In progress'],
  ['shipped', 'Published'],
  ['declined', "Won't do"],
];
const PRIORITY = [
  ['must', 'Must have'],
  ['should', 'Should have'],
  ['nice', 'Nice to have'],
];
const OPEN = new Set(['new', 'planned', 'in_progress']);
const UP = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg>';
const PEN = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';

const list = document.getElementById('idea-list');
const dialog = document.getElementById('idea-dialog');
const form = document.getElementById('idea-form');
const errorEl = document.getElementById('idea-error');
const delBtn = document.getElementById('idea-delete');

let ideas = [];
let me = null;
let filter = 'open';
let sort = 'votes';
let prio = 'any';
let editing = null;

async function load() {
  try {
    ({ ideas, me } = await api('/api/ideas'));
    render();
  } catch (err) {
    list.innerHTML = `<li class="form-error">${esc(err.message)}</li>`;
  }
}

const canEdit = (i) => !i.created_by || i.created_by === me;

function render() {
  const shown = ideas
    .filter((i) => filter === 'all' || (filter === 'shipped' ? i.status === 'shipped' : OPEN.has(i.status)))
    .filter((i) => prio === 'any' || (prio === 'none' ? !i.priority : i.priority === prio))
    .sort((a, b) => sort === 'new'
      ? b.created_at - a.created_at
      : b.voters.length - a.voters.length || b.created_at - a.created_at);
  if (!shown.length) {
    list.innerHTML = `<li class="idea-empty">${prio !== 'any' ? 'No ideas with this priority here.' : filter === 'shipped' ? 'Nothing published yet.' : 'No ideas here yet. Post the first one.'}</li>`;
    return;
  }
  list.innerHTML = shown.map((i) => {
    const voted = i.voters.some((v) => v.id === me);
    const n = i.voters.length;
    return `
    <li class="card idea" data-id="${esc(i.id)}">
      <button class="vote-btn" type="button" data-vote aria-pressed="${voted}"
        aria-label="${voted ? 'Remove your vote' : 'Vote'} for ${esc(i.title)} (${n} vote${n === 1 ? '' : 's'})"
        title="${voted ? 'You voted. Click to take your vote back.' : 'Vote for this'}">
        ${UP}<b>${n}</b><small>${n === 1 ? 'vote' : 'votes'}</small>
      </button>
      <div class="idea-main">
        <div class="idea-top">
          <h3>${esc(i.title)}</h3>
          ${canEdit(i) ? `<button class="idea-edit" type="button" data-edit aria-label="Edit idea">${PEN}</button>` : ''}
        </div>
        ${i.details ? `<p class="idea-details">${esc(i.details)}</p>` : ''}
        <div class="idea-meta">
          <select class="status-sel s-${esc(i.status)}" data-status aria-label="Status of ${esc(i.title)}">
            ${STATUS.map(([v, l]) => `<option value="${v}"${v === i.status ? ' selected' : ''}>${l}</option>`).join('')}
          </select>
          <select class="prio-sel p-${esc(i.priority || 'none')}" data-priority aria-label="Priority of ${esc(i.title)}">
            <option value=""${i.priority ? '' : ' selected'}>Set priority</option>
            ${PRIORITY.map(([v, l]) => `<option value="${v}"${v === i.priority ? ' selected' : ''}>${l}</option>`).join('')}
          </select>
          <span>${i.author_name ? `Posted by ${esc(i.author_name)}` : 'From the backlog'} · ${timeAgo(i.created_at)}</span>
        </div>
        ${n ? `<div class="voters" aria-label="Voted by">
          ${i.voters.map((v) => `<span class="voter${v.id === me ? ' me' : ''}"><i>${esc(initials(v.name))}</i>${esc(v.id === me ? 'You' : v.name)}</span>`).join('')}
        </div>` : ''}
      </div>
    </li>`;
  }).join('');
}

function replace(idea) {
  const k = ideas.findIndex((x) => x.id === idea.id);
  if (k === -1) ideas.unshift(idea); else ideas[k] = idea;
}

list.addEventListener('click', async (e) => {
  const li = e.target.closest('.idea');
  if (!li) return;
  const idea = ideas.find((x) => x.id === li.dataset.id);
  if (!idea) return;
  const vote = e.target.closest('[data-vote]');
  if (vote) {
    vote.disabled = true;
    try {
      const res = await api(`/api/ideas/${encodeURIComponent(idea.id)}/vote`, { method: 'POST' });
      replace(res.idea);
      render();
      list.querySelector(`[data-id="${CSS.escape(idea.id)}"] [data-vote]`)?.focus();
    } catch (err) { toast(err.message, true); vote.disabled = false; }
    return;
  }
  if (e.target.closest('[data-edit]')) openDialog(idea);
});

list.addEventListener('change', async (e) => {
  const sel = e.target.closest('[data-status], [data-priority]');
  if (!sel) return;
  const id = sel.closest('.idea').dataset.id;
  const isPrio = sel.matches('[data-priority]');
  try {
    const res = await api(`/api/ideas/${encodeURIComponent(id)}`, { method: 'PATCH', body: isPrio ? { priority: sel.value } : { status: sel.value } });
    replace(res.idea);
    render();
    toast(isPrio ? 'Priority updated' : 'Status updated');
  } catch (err) { toast(err.message, true); render(); }
});

function openDialog(idea = null) {
  editing = idea;
  form.reset();
  errorEl.textContent = '';
  document.getElementById('idea-eyebrow').textContent = idea ? 'Edit idea' : 'New idea';
  document.getElementById('idea-save').textContent = idea ? 'Save' : 'Post idea';
  delBtn.hidden = !idea;
  if (idea) { form.title.value = idea.title; form.details.value = idea.details || ''; }
  form.priority.value = idea?.priority || '';
  dialog.showModal();
  form.title.focus();
}

document.getElementById('new-idea').addEventListener('click', () => openDialog());
dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = { title: form.title.value, details: form.details.value, priority: form.priority.value };
  if (!body.title.trim()) { errorEl.textContent = 'Add a title'; form.title.focus(); return; }
  const btn = document.getElementById('idea-save');
  btn.disabled = true;
  try {
    const res = editing
      ? await api(`/api/ideas/${encodeURIComponent(editing.id)}`, { method: 'PATCH', body })
      : await api('/api/ideas', { method: 'POST', body });
    replace(res.idea);
    if (!editing && !OPEN.has(filter === 'all' ? 'new' : filter)) setFilter('open');
    render();
    dialog.close();
    toast(editing ? 'Idea saved' : 'Idea posted with your vote');
  } catch (err) { errorEl.textContent = err.message; }
  btn.disabled = false;
});

delBtn.addEventListener('click', async () => {
  if (!editing || !confirm(`Delete "${editing.title}"? Its votes are deleted too.`)) return;
  try {
    await api(`/api/ideas/${encodeURIComponent(editing.id)}`, { method: 'DELETE' });
    ideas = ideas.filter((x) => x.id !== editing.id);
    dialog.close();
    render();
    toast('Idea deleted');
  } catch (err) { errorEl.textContent = err.message; }
});

function setFilter(f) {
  filter = f;
  document.querySelectorAll('[data-filter]').forEach((b) => {
    b.classList.toggle('active', b.dataset.filter === f);
    b.setAttribute('aria-selected', String(b.dataset.filter === f));
  });
}
document.querySelectorAll('[data-filter]').forEach((b) => b.addEventListener('click', () => { setFilter(b.dataset.filter); render(); }));
document.querySelectorAll('[data-prio]').forEach((b) => b.addEventListener('click', () => {
  prio = b.dataset.prio;
  document.querySelectorAll('[data-prio]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  render();
}));
document.querySelectorAll('[data-sort]').forEach((b) => b.addEventListener('click', () => {
  sort = b.dataset.sort;
  document.querySelectorAll('[data-sort]').forEach((x) => x.classList.toggle('active', x === b));
  render();
}));

load();
