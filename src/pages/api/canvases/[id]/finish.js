import { env } from 'cloudflare:workers';
import { handler, json, readJson, str, randomId, now, HttpError } from '../../../../lib/util.js';
import { canvasAccess } from '../../../../lib/access.js';
import { sendEmail, emailLayout, escHtml } from '../../../../lib/email.js';

/**
 * POST /api/canvases/:id/finish — a client (share link) says "I'm done with this round".
 * { author_name, author_email?, message? }. Counts their comments since their last finish.
 */
export const POST = handler(async ({ params, request, url }) => {
  const { canvas, role } = await canvasAccess(env.DB, params.id, { user: null, request });
  if (role !== 'guest') throw new HttpError(400, 'Only clients finish a review');
  const b = await readJson(request);
  const name = str(b.author_name, { required: true, max: 80, name: 'Your name' });
  const email = str(b.author_email, { max: 200, name: 'Email' }) || null;
  const message = str(b.message, { max: 2000, name: 'Message' }) || null;

  const last = await env.DB.prepare(
    'SELECT MAX(created_at) AS t FROM review_rounds WHERE canvas_id = ? AND guest_name = ? COLLATE NOCASE'
  ).bind(canvas.id, name).first();
  const since = last?.t || 0;
  const t = now();
  const { results: comments } = await env.DB.prepare(
    `SELECT c.body, c.created_at, t.number, t.page_path, t.kind, t.original_text, t.suggested_text
     FROM comments c JOIN threads t ON t.id = c.thread_id
     WHERE t.canvas_id = ? AND c.is_guest = 1 AND c.author_name = ? COLLATE NOCASE AND c.created_at > ? AND c.created_at <= ?
     ORDER BY c.created_at ASC LIMIT 500`
  ).bind(canvas.id, name, since, t).all();
  if (!comments.length) throw new HttpError(400, 'Leave at least one comment before finishing your review');

  const id = randomId();
  await env.DB.prepare(
    `INSERT INTO review_rounds (id, canvas_id, guest_name, guest_email, message, comment_count, since, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, canvas.id, name, email, message, comments.length, since, t).run();

  // Tell the team (if email is set up). Failure never blocks the client.
  const { results: team } = canvas.team
    ? await env.DB.prepare('SELECT u.email FROM users u JOIN team_members m ON m.email = lower(u.email)').all()
    : await env.DB.prepare('SELECT email FROM users WHERE id = ?').bind(canvas.created_by).all();
  const appOrigin = env.APP_ORIGIN || url.origin;
  const rows = comments.slice(0, 50).map((c) => `<tr><td style="padding:8px 0;border-top:1px solid #e2e7e5;font-size:14px;line-height:1.5">
      <b>#${c.number}</b> <span style="color:#86969d">${escHtml(c.page_path)}</span><br>
      ${c.kind === 'text' && c.original_text ? `<span style="text-decoration:line-through;color:#b3261e">${escHtml(c.original_text.slice(0, 200))}</span> → <span style="color:#1c7a4b">${escHtml((c.suggested_text || 'remove').slice(0, 200))}</span><br>` : ''}
      ${escHtml(c.body.slice(0, 400))}</td></tr>`).join('');
  await sendEmail(env, {
    to: team.map((u) => u.email),
    subject: `${name} finished reviewing ${canvas.name} (${comments.length} comment${comments.length === 1 ? '' : 's'})`,
    html: emailLayout({
      heading: `${name} finished their review`,
      intro: `${escHtml(name)} left <b>${comments.length}</b> comment${comments.length === 1 ? '' : 's'} on <b>${escHtml(canvas.name)}</b>.${message ? `<br><br>“${escHtml(message)}”` : ''}`,
      rows: `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>`,
      button: { href: `${appOrigin}/app/c/${canvas.id}?round=${id}`, label: 'Open the review' },
    }),
    text: `${name} finished reviewing ${canvas.name} with ${comments.length} comment${comments.length === 1 ? "" : "s"}.\n${message ? `\n"${message}"\n` : ''}\nOpen: ${appOrigin}/app/c/${canvas.id}?round=${id}`,
  });

  return json({ round: { id, comment_count: comments.length, created_at: t } }, 201);
});
