import { HttpError, str } from './util.js';
import { filesForCanvasStmt, filesForThreadStmt } from './files.js';
import { ensureLabels } from './labels.js';

const COMMENT_COLS = 'c.id, c.thread_id, c.author_name, c.is_guest, c.body, c.created_at, c.edited_at, c.user_id';
// read_at is per signed-in user (0 when there is none, i.e. guests).
const THREAD_COLS = `t.*, u.name AS assignee_name, COALESCE(r.read_at, 0) AS read_at`;
const THREAD_FROM = `threads t
  LEFT JOIN users u ON u.id = t.assignee_id
  LEFT JOIN thread_reads r ON r.thread_id = t.id AND r.user_id = ?`;

// client_input = waiting on the client, or clients still discussing it among themselves.
export const STATUSES = ['open', 'in_progress', 'client_input', 'in_review', 'resolved'];
export const PRIORITIES = ['high', 'medium', 'low'];

function shape(t, comments, files = [], guest = false) {
  let labels = [];
  try { labels = JSON.parse(t.labels || '[]'); } catch { /* bad data */ }
  let focus = null;
  try { focus = t.focus ? JSON.parse(t.focus) : null; } catch { /* bad data */ }
  // Browser and device details of whoever commented are for the team only.
  const { browser, os, viewport_h, page_title, ...pub } = t;
  const byComment = new Map();
  for (const f of files) {
    if (f.kind === 'file' && f.comment_id) {
      if (!byComment.has(f.comment_id)) byComment.set(f.comment_id, []);
      byComment.get(f.comment_id).push(f);
    }
  }
  return {
    ...(guest ? pub : t),
    focus,
    labels: Array.isArray(labels) ? labels : [],
    screenshot: files.find((f) => f.kind === 'screenshot') || null,
    file_count: files.filter((f) => f.kind === 'file').length,
    comments: comments.map((c) => ({ ...c, files: byComment.get(c.id) || [] })),
  };
}

/**
 * All threads of a canvas with their comments, in two queries.
 * Guests (no userId, guest: true) only get public threads.
 */
export async function listThreads(db, canvasId, { userId = null, guest = false } = {}) {
  const vis = guest ? `AND t.visibility = 'public'` : '';
  const [threads, comments, files] = await db.batch([
    db.prepare(`SELECT ${THREAD_COLS} FROM ${THREAD_FROM} WHERE t.canvas_id = ? ${vis} ORDER BY t.number ASC`)
      .bind(userId, canvasId),
    db.prepare(
      `SELECT ${COMMENT_COLS} FROM comments c JOIN threads t ON t.id = c.thread_id
       WHERE t.canvas_id = ? ${vis} ORDER BY c.created_at ASC`
    ).bind(canvasId),
    filesForCanvasStmt(db, canvasId, guest),
  ]);
  const filesByThread = new Map();
  for (const f of files.results) {
    if (!filesByThread.has(f.thread_id)) filesByThread.set(f.thread_id, []);
    filesByThread.get(f.thread_id).push(f);
  }
  const byThread = new Map();
  for (const c of comments.results) {
    if (!byThread.has(c.thread_id)) byThread.set(c.thread_id, []);
    byThread.get(c.thread_id).push(c);
  }
  return threads.results.map((t) => shape(t, byThread.get(t.id) || [], filesByThread.get(t.id) || [], guest));
}

export async function getThread(db, id, { userId = null, guest = false } = {}) {
  const t = await db.prepare(`SELECT ${THREAD_COLS} FROM ${THREAD_FROM} WHERE t.id = ?`).bind(userId, id).first();
  if (!t) return null;
  const [c, f] = await db.batch([
    db.prepare(`SELECT ${COMMENT_COLS} FROM comments c WHERE c.thread_id = ? ORDER BY c.created_at ASC`).bind(id),
    filesForThreadStmt(db, id),
  ]);
  return shape(t, c.results, f.results, guest);
}

/** Validates the team-editable workflow fields. Returns only the keys that were sent. */
export async function workflowFields(db, b, canvas) {
  const out = {};
  if (b.status !== undefined) {
    if (!STATUSES.includes(b.status)) throw new HttpError(400, 'Invalid status');
    out.status = b.status;
  }
  if (b.priority !== undefined) {
    if (b.priority === null || b.priority === '') out.priority = null;
    else if (PRIORITIES.includes(b.priority)) out.priority = b.priority;
    else throw new HttpError(400, 'Invalid priority');
  }
  if (b.visibility !== undefined) {
    if (b.visibility !== 'public' && b.visibility !== 'private') throw new HttpError(400, 'Invalid visibility');
    out.visibility = b.visibility;
  }
  if (b.assignee_id !== undefined) {
    if (b.assignee_id === null || b.assignee_id === '') out.assignee_id = null;
    else {
      const id = String(b.assignee_id);
      const u = canvas.team
        ? await db.prepare('SELECT u.id FROM users u JOIN team_members m ON m.email = lower(u.email) WHERE u.id = ?').bind(id).first()
        : (id === canvas.created_by ? { id } : null);
      if (!u) throw new HttpError(400, 'Unknown team member');
      out.assignee_id = u.id;
    }
  }
  if (b.labels !== undefined) {
    if (!Array.isArray(b.labels)) throw new HttpError(400, 'Labels must be a list');
    const clean = [...new Set(b.labels.map((l) => str(l, { max: 30, name: 'Label' })).filter(Boolean))].slice(0, 10);
    // Only team canvases add to the shared label list; personal ones keep their labels to themselves.
    if (canvas.team) await ensureLabels(db, clean);
    out.labels = JSON.stringify(clean);
  }
  return out;
}

/** SET clause + values for an UPDATE, keeping resolved_at in step with status. */
export function updateClause(fields, t) {
  const sets = [], vals = [];
  for (const [k, v] of Object.entries(fields)) { sets.push(`${k} = ?`); vals.push(v); }
  if (fields.status) {
    sets.push(`resolved_at = CASE WHEN ? = 'resolved' THEN COALESCE(resolved_at, ?) ELSE NULL END`);
    vals.push(fields.status, t);
  }
  sets.push('updated_at = ?');
  vals.push(t);
  return { sql: sets.join(', '), vals };
}
