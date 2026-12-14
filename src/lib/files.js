/**
 * Attachments: bytes in R2 (env.FILES), metadata in D1 (attachments table).
 * Only a small allow-list of types is accepted and the bytes must match the declared type,
 * so nothing that a browser could run (HTML, SVG, JS) is ever stored or served.
 */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_FILES_PER_COMMENT = 10;

export const TYPES = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};
export const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/** True when the first bytes match the claimed type (magic numbers). */
export function sniffMatches(mime, bytes) {
  const b = new Uint8Array(bytes.slice(0, 12));
  const ascii = (from, to) => String.fromCharCode(...b.slice(from, to));
  switch (mime) {
    case 'image/png': return b[0] === 0x89 && ascii(1, 4) === 'PNG';
    case 'image/jpeg': return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    case 'image/gif': return ascii(0, 4) === 'GIF8';
    case 'image/webp': return ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP';
    case 'application/pdf': return ascii(0, 5) === '%PDF-';
    default: return false;
  }
}

const FILE_COLS = 'a.id, a.thread_id, a.comment_id, a.kind, a.name, a.mime, a.size, a.width, a.height, a.created_at';

export function filesForCanvasStmt(db, canvasId, guest) {
  return db.prepare(
    `SELECT ${FILE_COLS} FROM attachments a JOIN threads t ON t.id = a.thread_id
     WHERE t.canvas_id = ? ${guest ? `AND t.visibility = 'public'` : ''} ORDER BY a.created_at ASC`
  ).bind(canvasId);
}
export function filesForThreadStmt(db, threadId) {
  return db.prepare(`SELECT ${FILE_COLS} FROM attachments a WHERE a.thread_id = ? ORDER BY a.created_at ASC`).bind(threadId);
}

/** Delete the R2 objects behind attachments matching `where` (call BEFORE deleting the rows). */
export async function purgeFiles(env, where, binds) {
  if (!env.FILES) return;
  const { results } = await env.DB.prepare(`SELECT r2_key FROM attachments WHERE ${where}`).bind(...binds).all();
  const keys = results.map((r) => r.r2_key);
  for (let i = 0; i < keys.length; i += 1000) {
    try { await env.FILES.delete(keys.slice(i, i + 1000)); } catch (err) { console.error('R2 purge failed', err); }
  }
}
