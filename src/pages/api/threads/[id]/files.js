import { env } from 'cloudflare:workers';
import { handler, json, randomId, now, str, HttpError } from '../../../../lib/util.js';
import { threadAccess, viewer } from '../../../../lib/access.js';
import { getThread } from '../../../../lib/threads.js';
import { TYPES, IMAGE_TYPES, MAX_FILE_BYTES, MAX_FILES_PER_COMMENT, sniffMatches } from '../../../../lib/files.js';

/**
 * POST /api/threads/:id/files?kind=screenshot|file&comment_id=…&w=…&h=…
 * Raw file bytes in the body; Content-Type = the file's type; X-File-Name = URI-encoded name.
 * Team members and share-link guests may upload to threads they can see.
 */
export const POST = handler(async ({ params, request, locals, url }) => {
  if (!env.FILES) throw new HttpError(503, 'File storage is not set up yet');
  const { thread, role } = await threadAccess(env.DB, params.id, { user: locals.user, request });

  const kind = url.searchParams.get('kind') === 'screenshot' ? 'screenshot' : 'file';
  const mime = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!TYPES[mime] || (kind === 'screenshot' && !IMAGE_TYPES.has(mime))) {
    throw new HttpError(415, 'Only PNG, JPG, GIF, WebP images and PDFs are allowed');
  }
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > MAX_FILE_BYTES) throw new HttpError(413, 'Files can be up to 10 MB');
  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength) throw new HttpError(400, 'Empty file');
  if (bytes.byteLength > MAX_FILE_BYTES) throw new HttpError(413, 'Files can be up to 10 MB');
  if (!sniffMatches(mime, bytes)) throw new HttpError(415, 'The file does not match its type');

  // The comment it belongs to must be on this thread.
  const commentId = url.searchParams.get('comment_id') || null;
  if (commentId) {
    const c = await env.DB.prepare('SELECT id FROM comments WHERE id = ? AND thread_id = ?').bind(commentId, thread.id).first();
    if (!c) throw new HttpError(400, 'Unknown comment');
  }
  if (kind === 'screenshot') {
    const has = await env.DB.prepare(`SELECT 1 FROM attachments WHERE thread_id = ? AND kind = 'screenshot'`).bind(thread.id).first();
    if (has) throw new HttpError(409, 'This comment already has a screenshot');
  } else {
    const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM attachments WHERE thread_id = ? AND kind = 'file' AND comment_id IS ?`)
      .bind(thread.id, commentId).first();
    if (n.n >= MAX_FILES_PER_COMMENT) throw new HttpError(400, `Up to ${MAX_FILES_PER_COMMENT} files per comment`);
  }

  let name = '';
  try { name = decodeURIComponent(request.headers.get('x-file-name') || ''); } catch { /* keep empty */ }
  name = str(name.replace(/[\\/\u0000-\u001f]/g, '_'), { max: 120 }) || (kind === 'screenshot' ? 'screenshot' : 'file');
  const dim = (k) => { const v = Math.round(Number(url.searchParams.get(k))); return v > 0 && v < 20000 ? v : null; };

  const id = randomId();
  const key = `${thread.canvas_id}/${thread.id}/${id}.${TYPES[mime]}`;
  await env.FILES.put(key, bytes, { httpMetadata: { contentType: mime } });
  await env.DB.prepare(
    `INSERT INTO attachments (id, thread_id, comment_id, kind, r2_key, name, mime, size, width, height, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, thread.id, commentId, kind, key, name, mime, bytes.byteLength, dim('w'), dim('h'), now()).run();

  return json({ id, thread: await getThread(env.DB, thread.id, viewer(role, locals.user)) }, 201);
});
