/**
 * /a?t=<signed token> — one-tap actions from the daily email.
 *
 * GET shows a confirm button instead of acting: mail scanners (Gmail, Outlook
 * Safe Links) open every link in an email, and must not dismiss things for you.
 * POST records the decision; the local watcher pulls it on its next run.
 */
import { clientIp } from './_lib/http.js';
import { rateLimit } from './_lib/rate.js';
import { verifyActionToken } from './_lib/sign.js';

const VERB = {
  save: ['Save', 'Saved. It stays pinned at the top of your list, with reminders before the deadline.'],
  applied: ['Mark as applied', 'Marked as applied. It moves to your Applied list.'],
  snooze: ['Hide for 7 days', 'Hidden for 7 days. It comes back after that if it is still open.'],
  dismiss: ['Not for me', 'Removed. You will not see it again.'],
  undo: ['Put it back on my list', 'Back on your list from the next digest.'],
};

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function page(title, body, status = 200) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="https://api.fontshare.com/v2/css?f[]=satoshi@400,500,700&amp;display=swap">
<style>*{box-sizing:border-box}body{margin:0;background:#fcfcfc;color:#2a2b23;font:400 16px/1.45 Satoshi,system-ui,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased}header{background:#1a1a1a;color:#fff;padding:22px 24px;font-size:17px;font-weight:700;letter-spacing:-.4px}main{max-width:480px;margin:0 auto;padding:56px 24px}h1{margin:0 0 12px;font-size:32px;font-weight:500;line-height:1.08;letter-spacing:-1px;color:#1a1a1a}p{margin:0 0 24px;color:rgba(42,43,35,.68)}button{display:block;width:100%;height:48px;margin-top:8px;border:1px solid #1a1a1a;border-radius:4px;background:#1a1a1a;color:#fff;font:inherit;font-size:16px;font-weight:500;cursor:pointer}button.ghost{background:transparent;color:#1a1a1a;border-color:rgba(42,43,35,.3)}</style></head>
<body><header>Scholarship Watcher</header><main>${body}</main></body></html>`,
    {
      status,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline' https://api.fontshare.com; font-src https://cdn.fontshare.com; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        'referrer-policy': 'no-referrer',
        'x-robots-tag': 'noindex',
      },
    },
  );
}

async function readToken(context) {
  const url = new URL(context.request.url);
  if (context.request.method === 'POST') {
    const form = await context.request.formData().catch(() => null);
    return { token: String(form?.get('t') ?? url.searchParams.get('t') ?? ''), undo: form?.get('undo') === '1' };
  }
  return { token: url.searchParams.get('t') ?? '', undo: false };
}

export async function onRequestGet(context) {
  const { token } = await readToken(context);
  const payload = await verifyActionToken(context.env.ADMIN_SECRET, token);
  if (!payload) return page('Link expired', '<h1>This link has expired</h1><p>Open the latest digest, or use the local dashboard.</p>', 400);
  const [verb] = VERB[payload.a];
  return page(
    verb,
    `<h1>${escapeHtml(payload.t || 'This opportunity')}</h1><p>${escapeHtml(verb)}?</p>
     <form method="post" action="/a"><input type="hidden" name="t" value="${escapeHtml(token)}"><button type="submit">${escapeHtml(verb)}</button></form>`,
  );
}

export async function onRequestPost(context) {
  const allowed = await rateLimit(context.env, `act:${clientIp(context.request)}`, 60, 3600);
  if (!allowed) return page('Slow down', '<h1>Too many actions</h1><p>Try again in an hour.</p>', 429);
  const { token, undo } = await readToken(context);
  const payload = await verifyActionToken(context.env.ADMIN_SECRET, token);
  if (!payload) return page('Link expired', '<h1>This link has expired</h1>', 400);

  const now = new Date();
  const until = payload.a === 'snooze' ? new Date(now.getTime() + 7 * 86_400_000).toISOString().slice(0, 10) : null;
  await context.env.DB.prepare(
    `INSERT INTO decisions (item_key, action, title, until, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(item_key) DO UPDATE SET action = excluded.action, title = excluded.title, until = excluded.until, created_at = excluded.created_at`,
  )
    .bind(payload.k, undo || payload.a === 'undo' ? 'undo' : payload.a, String(payload.t ?? '').slice(0, 160), undo ? null : until, now.toISOString())
    .run();

  if (undo || payload.a === 'undo') return page('Undone', `<h1>Undone</h1><p>${escapeHtml(payload.t || 'It')} is back on your list from the next digest.</p>`);
  const [, done] = VERB[payload.a];
  return page(
    'Done',
    `<h1>Done</h1><p>${escapeHtml(done)}</p>
     <form method="post" action="/a"><input type="hidden" name="t" value="${escapeHtml(token)}"><input type="hidden" name="undo" value="1"><button class="ghost" type="submit">Undo</button></form>`,
  );
}
