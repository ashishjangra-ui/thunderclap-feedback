import { env } from 'cloudflare:workers';
import { handler, json, readJson, str, randomId, now, HttpError } from '../../../lib/util.js';
import { sha256 } from '../../../lib/auth.js';
import { emailEnabled, sendEmail, emailLayout, escHtml } from '../../../lib/email.js';

const VALID_MINUTES = 60;

/**
 * POST /api/auth/forgot — { email }. Emails a one-time reset link if the account exists.
 * The answer is the same whether or not the account exists, so emails can't be probed.
 */
export const POST = handler(async ({ request, url }) => {
  if (!emailEnabled(env)) {
    throw new HttpError(503, "Password reset emails aren't set up yet. Ask the person who runs the tool to reset it for you.");
  }
  const b = await readJson(request);
  const email = str(b.email, { required: true, max: 200, name: 'Email' }).toLowerCase();
  const user = await env.DB.prepare(
    'SELECT u.id, u.name, u.email FROM users u JOIN team_members m ON m.email = lower(u.email) WHERE u.email = ?'
  ).bind(email).first();
  if (user) {
    const t = now();
    // At most one email a minute per account.
    const recent = await env.DB.prepare('SELECT 1 FROM password_resets WHERE user_id = ? AND created_at > ?')
      .bind(user.id, t - 60_000).first();
    if (!recent) {
      const token = randomId(32);
      await env.DB.prepare('INSERT INTO password_resets (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
        .bind(await sha256(token), user.id, t, t + VALID_MINUTES * 60_000).run();
      const link = `${env.APP_ORIGIN || url.origin}/reset?token=${encodeURIComponent(token)}`;
      await sendEmail(env, {
        to: user.email,
        subject: 'Reset your Thunderclap Feedback password',
        html: emailLayout({
          heading: 'Reset your password',
          intro: `Hi ${escHtml(user.name)}, someone asked to reset the password for this account. Use the button below to choose a new one. The link works once and expires in ${VALID_MINUTES} minutes.`,
          button: { href: link, label: 'Choose a new password' },
          footer: "If you didn't ask for this, ignore this email. Your password stays the same.",
        }),
        text: `Reset your Thunderclap Feedback password (link expires in ${VALID_MINUTES} minutes):\n${link}\n\nIf you didn't ask for this, ignore this email.`,
      });
    }
  }
  return json({ ok: true });
});
