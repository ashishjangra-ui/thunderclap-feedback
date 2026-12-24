import { env } from 'cloudflare:workers';
import { handler, json, readJson, str, num, randomId, now, normPath, HttpError } from '../../../../lib/util.js';
import { canvasAccess, viewer } from '../../../../lib/access.js';
import { listThreads, getThread, workflowFields } from '../../../../lib/threads.js';
import { eventStmt } from '../../../../lib/activity.js';
import { labelsForCanvas } from '../../../../lib/labels.js';

const BREAKPOINTS = new Set(['desktop', 'tablet', 'mobile']);

/** Client-reported details: cut to size rather than refuse the comment over them. */
const info = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '') || null;

/** {x,y,w,h,px,py} as 0..1 fractions of the screenshot, or null. */
function cleanFocus(f) {
  if (!f || typeof f !== 'object') return null;
  const out = {};
  for (const k of ['x', 'y', 'w', 'h', 'px', 'py']) {
    const n = num(f[k]);
    if (n === null) return null;
    out[k] = Math.round(Math.min(1, Math.max(0, n)) * 10000) / 10000;
  }
  return JSON.stringify(out);
}

// GET /api/canvases/:id/threads — all threads + comments (team or share-link guest).
export const GET = handler(async ({ params, request, locals }) => {
  const { canvas, role } = await canvasAccess(env.DB, params.id, { user: locals.user, request });
  const [threads, labels] = await Promise.all([listThreads(env.DB, canvas.id, viewer(role, locals.user)), labelsForCanvas(env.DB, canvas)]);
  return json({ threads, labels });
});

// POST /api/canvases/:id/threads — drop a new pin with its first comment.
export const POST = handler(async ({ params, request, locals }) => {
  const { canvas, role } = await canvasAccess(env.DB, params.id, { user: locals.user, request });
  if (canvas.archived) throw new HttpError(400, 'This canvas is archived');
  const b = await readJson(request);
  const a = b.anchor || {};

  // A text change suggestion carries the original copy and the proposed copy; its note is optional.
  const tc = b.text_change && typeof b.text_change === 'object' ? b.text_change : null;
  const original = tc ? str(tc.original, { required: true, max: 5000, name: 'Original text' }) : null;
  const suggested = tc ? str(tc.suggested, { max: 5000, name: 'Suggested text' }) : null;
  if (tc && suggested === original) throw new HttpError(400, 'The suggested text is the same as the original');
  const text = tc ? (str(b.body, { max: 5000, name: 'Comment' }) || '') : str(b.body, { required: true, max: 5000, name: 'Comment' });
  const docX = num(a.doc_x), docY = num(a.doc_y);
  if (docX === null || docY === null) throw new HttpError(400, 'Missing pin position');

  const author = role === 'team'
    ? { name: locals.user.name, email: locals.user.email, userId: locals.user.id, guest: 0 }
    : {
        name: str(b.author_name, { required: true, max: 80, name: 'Your name' }),
        email: str(b.author_email, { max: 200, name: 'Email' }) || null,
        userId: null,
        guest: 1,
      };

  const client = b.client && typeof b.client === 'object' ? b.client : {};
  const t = now();
  const threadId = randomId();
  const clamp = (v) => (v === null ? null : Math.min(1, Math.max(0, v)));
  const breakpoint = BREAKPOINTS.has(b.breakpoint) ? b.breakpoint : 'desktop';
  // Team members may post a private (team-only) comment; client comments are always public.
  const visibility = role === 'team' && b.visibility === 'private' ? 'private' : 'public';
  const labels = role === 'team' && b.labels !== undefined
    ? (await workflowFields(env.DB, { labels: b.labels }, canvas)).labels
    : '[]';

  // Number is assigned inside the INSERT so concurrent pins don't collide in practice.
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO threads (id, canvas_id, number, page_path, selector, x_pct, y_pct, doc_x, doc_y, viewport_w, breakpoint, status, visibility, labels, kind, original_text, suggested_text, viewport_h, page_title, browser, os, focus, created_at, updated_at)
       VALUES (?, ?, (SELECT COALESCE(MAX(number), 0) + 1 FROM threads WHERE canvas_id = ?), ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      threadId, canvas.id, canvas.id, normPath(a.page_path),
      str(a.selector, { max: 2000 }) || null, clamp(num(a.x_pct)), clamp(num(a.y_pct)),
      docX, docY, Math.round(num(a.viewport_w, 0)) || null, breakpoint, visibility, labels,
      tc ? 'text' : 'comment', original, tc ? (suggested || '') : null,
      Math.round(num(a.viewport_h, 0)) || null, info(client.page_title, 200), info(client.browser, 60), info(client.os, 60),
      cleanFocus(a.focus), t, t
    ),
    env.DB.prepare(
      `INSERT INTO comments (id, thread_id, user_id, author_name, author_email, is_guest, body, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(randomId(), threadId, author.userId, author.name, author.email, author.guest, text, t),
    eventStmt(env.DB, threadId, author, 'created', t),
    ...JSON.parse(labels).map((l) => eventStmt(env.DB, threadId, author, 'label_add', t, { to: l })),
    ...(author.userId
      ? [env.DB.prepare('INSERT OR REPLACE INTO thread_reads (user_id, thread_id, read_at) VALUES (?, ?, ?)').bind(author.userId, threadId, t)]
      : []),
  ]);

  return json({ thread: await getThread(env.DB, threadId, viewer(role, locals.user)) }, 201);
});
