/** The activity log of a comment. Statements run in the same batch as the change, so the two can't drift apart. */

// What a client can already see on a comment. Assignee, visibility, edits (with the old text) and deleted replies are for the team.
const GUEST_TYPES = ['created', 'status', 'priority', 'label_add', 'label_remove'];

const INSERT = 'INSERT INTO thread_events (thread_id, user_id, actor_name, is_guest, type, from_val, to_val, created_at)';

/** One event on one thread. actor = { userId, name, guest } */
export function eventStmt(db, threadId, actor, type, t, { from = null, to = null } = {}) {
  return db.prepare(`${INSERT} VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(threadId, actor.userId, actor.name, actor.guest ? 1 : 0, type, from, to, t);
}

/**
 * Events for a workflow change (fields from workflowFields). Must run BEFORE the UPDATE: each one compares
 * the new value with what is stored, so threads that already have that value get no entry.
 * scope/binds: which threads, as SQL on the threads table.
 */
export function changeStmts(db, fields, user, t, scope, binds) {
  const out = [];
  const who = [user.id, user.name];
  for (const k of ['status', 'priority', 'visibility']) {
    if (fields[k] === undefined) continue;
    out.push(db.prepare(`${INSERT} SELECT id, ?, ?, 0, ?, ${k}, ?, ? FROM threads WHERE ${scope} AND ${k} IS NOT ?`)
      .bind(...who, k, fields[k], t, ...binds, fields[k]));
  }
  if (fields.assignee_id !== undefined) {
    out.push(db.prepare(
      `${INSERT} SELECT id, ?, ?, 0, 'assignee', (SELECT name FROM users WHERE users.id = threads.assignee_id),
         (SELECT name FROM users WHERE users.id = ?), ? FROM threads WHERE ${scope} AND assignee_id IS NOT ?`
    ).bind(...who, fields.assignee_id, t, ...binds, fields.assignee_id));
  }
  if (fields.labels !== undefined) {
    const inScope = `(SELECT id AS tid, COALESCE(labels, '[]') AS cur FROM threads WHERE ${scope}) x`;
    out.push(db.prepare(
      `${INSERT} SELECT x.tid, ?, ?, 0, 'label_remove', o.value, NULL, ? FROM ${inScope}, json_each(x.cur) o
       WHERE NOT EXISTS (SELECT 1 FROM json_each(?) n WHERE n.value = o.value COLLATE NOCASE)`
    ).bind(...who, t, ...binds, fields.labels));
    out.push(db.prepare(
      `${INSERT} SELECT x.tid, ?, ?, 0, 'label_add', NULL, n.value, ? FROM ${inScope}, json_each(?) n
       WHERE NOT EXISTS (SELECT 1 FROM json_each(x.cur) o WHERE o.value = n.value COLLATE NOCASE)`
    ).bind(...who, t, ...binds, fields.labels));
  }
  return out;
}

/** Newest first. */
export async function listEvents(db, threadId, { guest = false } = {}) {
  const only = guest ? `AND type IN (${GUEST_TYPES.map((x) => `'${x}'`).join(',')})` : '';
  const { results } = await db.prepare(
    `SELECT id, actor_name, is_guest, type, from_val, to_val, created_at FROM thread_events
     WHERE thread_id = ? ${only} ORDER BY id DESC LIMIT 200`
  ).bind(threadId).all();
  return results;
}
