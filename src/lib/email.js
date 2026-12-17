/**
 * Outgoing email through Resend (https://resend.com). Set two secrets to turn it on:
 *   npx wrangler secret put RESEND_API_KEY
 *   npx wrangler secret put EMAIL_FROM      e.g. "Thunderclap Feedback <feedback@yourdomain.com>"
 * Without them, sendEmail() does nothing and returns false, so features degrade quietly.
 */
const DEV = import.meta.env.DEV; // `astro dev`: print emails to the terminal instead of sending

export function emailEnabled(env) {
  return DEV || !!(env.RESEND_API_KEY && env.EMAIL_FROM);
}

export const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Wraps content in a plain, readable layout. `rows` is trusted HTML built with escHtml. */
export function emailLayout({ heading, intro = '', rows = '', button = null, footer = '' }) {
  return `<!doctype html><html><body style="margin:0;background:#f4f6f5;font-family:Arial,Helvetica,sans-serif;color:#0f1518">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:24px 12px"><tr><td align="center">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;border:1px solid #e2e7e5">
    <tr><td style="padding:22px 28px;border-bottom:3px solid #abe5b1;font-weight:bold;font-size:14px;letter-spacing:.04em">THUNDERCLAP FEEDBACK</td></tr>
    <tr><td style="padding:26px 28px">
      <h1 style="margin:0 0 12px;font-size:22px;line-height:1.3">${escHtml(heading)}</h1>
      ${intro ? `<p style="margin:0 0 18px;font-size:15px;line-height:1.55;color:#3a4549">${intro}</p>` : ''}
      ${rows}
      ${button ? `<p style="margin:22px 0 4px"><a href="${escHtml(button.href)}" style="display:inline-block;background:#abe5b1;color:#0c3c30;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:999px">${escHtml(button.label)}</a></p>` : ''}
      ${footer ? `<p style="margin:20px 0 0;font-size:12px;line-height:1.5;color:#86969d">${footer}</p>` : ''}
    </td></tr>
  </table></td></tr></table></body></html>`;
}

export async function sendEmail(env, { to, subject, html, text }) {
  if (!emailEnabled(env)) return false;
  if (DEV && !env.RESEND_API_KEY) {
    console.log(`[dev email] to=${[].concat(to).join(', ')} subject=${subject}\n${text}`);
    return true;
  }
  const list = (Array.isArray(to) ? to : [to]).filter(Boolean);
  if (!list.length) return false;
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: env.EMAIL_FROM, to: list, subject, html, text }),
    });
    if (!res.ok) {
      console.error('Email failed', res.status, (await res.text()).slice(0, 300));
      return false;
    }
    return true;
  } catch (err) {
    console.error('Email failed', err);
    return false;
  }
}
