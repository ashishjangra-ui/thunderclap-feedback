const COMMENT_COLS = 'c.id, c.thread_id, c.author_name, c.is_guest, c.body, c.created_at, c.user_id';

/** All threads of a canvas with their comments, in two queries. */
export async function listThreads(db, canvasId) {
  const [threads, comments] = await db.batch([
    db.prepare('SELECT * FROM threads WHERE canvas_id = ? ORDER BY number ASC').bind(canvasId),
    db.prepare(
      `SELECT ${COMMENT_COLS} FROM comments c JOIN threads t ON t.id = c.thread_id
       WHERE t.canvas_id = ? ORDER BY c.created_at ASC`
    ).bind(canvasId),
  ]);
  const byThread = new Map();
  for (const c of comments.results) {
    if (!byThread.has(c.thread_id)) byThread.set(c.thread_id, []);
    byThread.get(c.thread_id).push(c);
  }
  return threads.results.map((t) => ({ ...t, comments: byThread.get(t.id) || [] }));
}

export async function getThread(db, id) {
  const t = await db.prepare('SELECT * FROM threads WHERE id = ?').bind(id).first();
  if (!t) return null;
  const c = await db.prepare(
    `SELECT ${COMMENT_COLS} FROM comments c WHERE c.thread_id = ? ORDER BY c.created_at ASC`
  ).bind(id).all();
  return { ...t, comments: c.results };
}
