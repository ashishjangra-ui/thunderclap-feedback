import { env } from 'cloudflare:workers';
import { handler, json, readJson, now, HttpError } from '../../lib/util.js';
import { LABEL_COLORS, listLabels, cleanLabelName, personalLabels } from '../../lib/labels.js';

function requireUser(locals) {
  if (!locals.user) throw new HttpError(401, 'Sign in required');
}
// The shared label list (names, colours, renames) belongs to the team.
function requireTeamMember(locals) {
  requireUser(locals);
  if (!locals.user.team) throw new HttpError(403, 'Shared labels can only be edited by the Thunderclap team');
}

// GET /api/labels — the workspace label list (team only; guests get labels with the threads).
export const GET = handler(async ({ locals }) => {
  requireUser(locals);
  if (!locals.user.team) return json({ labels: await personalLabels(env.DB, locals.user.id) });
  return json({ labels: await listLabels(env.DB) });
});

// POST /api/labels — { name, color } create (or recolour, if it exists) a label.
export const POST = handler(async ({ request, locals }) => {
  requireUser(locals);
  const b = await readJson(request);
  const name = cleanLabelName(b.name);
  // Personal accounts: nothing shared is stored; the label lives on their own comments (grey).
  if (!locals.user.team) return json({ labels: await personalLabels(env.DB, locals.user.id, [name]) }, 201);
  const color = LABEL_COLORS.includes(b.color) ? b.color : 'gray';
  await env.DB.prepare(
    `INSERT INTO labels (name, color, created_at) VALUES (?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET color = excluded.color`
  ).bind(name, color, now()).run();
  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM labels').first();
  if (count.n > 500) throw new HttpError(400, 'Too many labels');
  return json({ labels: await listLabels(env.DB) }, 201);
});

// Threads whose label list contains `name` (any case).
// Only team canvases: personal canvases' comments are never touched by shared-label edits.
const HAS = `threads.canvas_id IN (SELECT id FROM canvases WHERE team = 1)
  AND EXISTS (SELECT 1 FROM json_each(threads.labels) j WHERE j.value = ? COLLATE NOCASE)`;

// PATCH /api/labels — { name, new_name?, color? } rename and/or recolour a label everywhere.
// Renaming onto another existing label merges the two.
export const PATCH = handler(async ({ request, locals }) => {
  requireTeamMember(locals);
  const b = await readJson(request);
  const name = cleanLabelName(b.name);
  const current = await env.DB.prepare('SELECT name, color FROM labels WHERE name = ?').bind(name).first();
  if (!current) throw new HttpError(404, 'Label not found');
  const newName = b.new_name === undefined ? current.name : cleanLabelName(b.new_name);
  const color = b.color === undefined ? current.color : LABEL_COLORS.includes(b.color) ? b.color : current.color;
  const t = now();
  const stmts = [];
  if (newName !== current.name) {
    const other = newName.toLowerCase() !== current.name.toLowerCase()
      ? await env.DB.prepare('SELECT name FROM labels WHERE name = ?').bind(newName).first()
      : null;
    if (other) {
      stmts.push(env.DB.prepare('DELETE FROM labels WHERE name = ?').bind(current.name));
    } else {
      stmts.push(env.DB.prepare('UPDATE labels SET name = ?, color = ? WHERE name = ?').bind(newName, color, current.name));
    }
    const target = other ? other.name : newName;
    stmts.push(env.DB.prepare(
      `UPDATE threads SET updated_at = ?, labels = (
         SELECT json_group_array(DISTINCT CASE WHEN j.value = ? COLLATE NOCASE THEN ? ELSE j.value END)
         FROM json_each(threads.labels) j)
       WHERE ${HAS}`
    ).bind(t, current.name, target, current.name));
  } else {
    stmts.push(env.DB.prepare('UPDATE labels SET color = ? WHERE name = ?').bind(color, current.name));
  }
  await env.DB.batch(stmts);
  return json({ labels: await listLabels(env.DB) });
});

// DELETE /api/labels?name=… — remove a label from the list and from every comment.
export const DELETE = handler(async ({ url, locals }) => {
  requireTeamMember(locals);
  const name = cleanLabelName(url.searchParams.get('name'));
  const t = now();
  const [, , upd] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO thread_events (thread_id, user_id, actor_name, type, from_val, created_at)
       SELECT id, ?, ?, 'label_remove', ?, ? FROM threads WHERE ${HAS}`
    ).bind(locals.user.id, locals.user.name, name, t, name),
    env.DB.prepare('DELETE FROM labels WHERE name = ?').bind(name),
    env.DB.prepare(
      `UPDATE threads SET updated_at = ?, labels = (
         SELECT json_group_array(j.value) FROM json_each(threads.labels) j WHERE j.value <> ? COLLATE NOCASE)
       WHERE ${HAS}`
    ).bind(t, name, name),
  ]);
  return json({ labels: await listLabels(env.DB), removed_from: upd.meta.changes });
});
