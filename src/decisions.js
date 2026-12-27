/**
 * What you decided about each opportunity: save it, mark it applied, hide it
 * for a week, or remove it for good. Decisions come from three places - the
 * local dashboard, the `decide` command, and signed links in the email (which
 * land on the hosted site and are pulled back here on every run).
 *
 * Keys: aggregator items use their store id; catalog programs use "p:<id>".
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from './config.js';
import { dateKey } from './util.js';

export const DECISIONS_FILE = join(paths.data, 'decisions.json');
export const ACTIONS = ['save', 'applied', 'snooze', 'dismiss', 'undo'];
export const ACTION_LABEL = {
  save: 'Save',
  applied: 'Applied',
  snooze: 'Later',
  dismiss: 'Not for me',
  undo: 'Undo',
};
export const SNOOZE_DAYS = 7;

const EMPTY = { version: 1, items: {}, shown: {} };

export function loadDecisions(file = DECISIONS_FILE) {
  if (!existsSync(file)) return structuredClone(EMPTY);
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return { version: 1, items: parsed.items ?? {}, shown: parsed.shown ?? {} };
  } catch {
    return structuredClone(EMPTY);
  }
}

export function saveDecisions(decisions, file = DECISIONS_FILE) {
  mkdirSync(paths.data, { recursive: true });
  const temp = `${file}.tmp`;
  writeFileSync(temp, `${JSON.stringify(decisions, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, file);
}

function addDays(date, days) {
  return dateKey(new Date(date.getFullYear(), date.getMonth(), date.getDate() + days));
}

/** Apply one action. Returns the updated record (or null after undo). */
export function decide(decisions, key, action, { title = null, at = new Date(), source = 'cli' } = {}) {
  if (!key || !ACTIONS.includes(action)) throw new Error(`Unknown action "${action}". Use one of: ${ACTIONS.join(', ')}`);
  if (action === 'undo') {
    // Kept as a dated record: the hosted site still holds the older press, and the
    // next sync must see that this is newer. stateOf() reads it as no decision.
    decisions.items[key] = { action, title: title ? String(title).slice(0, 160) : decisions.items[key]?.title ?? null, at: at.toISOString(), source };
    return null;
  }
  const record = {
    action,
    title: title ? String(title).slice(0, 160) : decisions.items[key]?.title ?? null,
    at: at.toISOString(),
    source,
  };
  if (action === 'snooze') record.until = addDays(at, SNOOZE_DAYS);
  decisions.items[key] = record;
  return record;
}

/** Current state of a key: saved / applied / snoozed / dismissed, or null. */
export function stateOf(decisions, key, now = new Date()) {
  const record = decisions?.items?.[key];
  if (!record) return null;
  if (record.action === 'snooze') return record.until && record.until > dateKey(now) ? 'snoozed' : null;
  return { save: 'saved', applied: 'applied', dismiss: 'dismissed' }[record.action] ?? null;
}

/** Remember the first day each key was shown, so "New" means new to you. */
export function markShown(decisions, keys, now = new Date()) {
  const today = dateKey(now);
  for (const key of keys) decisions.shown[key] ??= today;
  return decisions;
}

export function firstShown(decisions, key) {
  return decisions?.shown?.[key] ?? null;
}

/* ------------------------------------------------------------------------ */
/* Signed email links                                                       */
/* ------------------------------------------------------------------------ */

const b64url = (buffer) => Buffer.from(buffer).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Per-purpose key so the admin secret itself never signs anything. */
function linkKey(secret) {
  return createHmac('sha256', secret).update('decision-links-v1').digest();
}

export function signToken(secret, payload) {
  const body = b64url(JSON.stringify(payload));
  const mac = b64url(createHmac('sha256', linkKey(secret)).update(body).digest());
  return `${body}.${mac}`;
}

export function verifyToken(secret, token, now = new Date()) {
  const [body, mac] = String(token ?? '').split('.');
  if (!body || !mac) return null;
  const expected = b64url(createHmac('sha256', linkKey(secret)).update(body).digest());
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    if (payload.e && payload.e < Math.floor(now.getTime() / 86_400_000)) return null;
    return payload;
  } catch {
    return null;
  }
}

/**
 * Build the four action links for a card, or null when the hosted site is not
 * configured (the email then just omits them).
 */
export function actionLinks(key, title, { baseUrl = process.env.CLOUD_URL, secret = process.env.CLOUD_ADMIN_SECRET, now = new Date(), actions = ['save', 'applied', 'snooze', 'dismiss'] } = {}) {
  if (!baseUrl || !secret) return null;
  const base = baseUrl.replace(/\/+$/, '');
  const expires = Math.floor(now.getTime() / 86_400_000) + 120;
  return actions.map((action) => ({
    action,
    label: ACTION_LABEL[action],
    url: `${base}/a?t=${signToken(secret, { k: key, a: action, t: String(title ?? '').slice(0, 90), e: expires })}`,
  }));
}

/**
 * Pull decisions made through email links from the hosted site and merge
 * them in (newest wins). Failures are non-fatal.
 */
export async function syncCloudDecisions(decisions, { baseUrl = process.env.CLOUD_URL, secret = process.env.CLOUD_ADMIN_SECRET, logger = console } = {}) {
  if (!baseUrl || !secret) return { pulled: 0, skipped: true };
  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/admin/decisions`, {
      headers: { 'x-admin-secret': secret },
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 404) return { pulled: 0, skipped: true, reason: 'hosted site not updated yet' };
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { decisions: remote = [] } = await response.json();
    let pulled = 0;
    for (const row of remote) {
      const key = String(row.item_key ?? '');
      if (!key) continue;
      const local = decisions.items[key];
      if (local && Date.parse(local.at) >= Date.parse(row.created_at)) continue;
      if (!ACTIONS.includes(row.action)) continue;
      decisions.items[key] = {
        action: row.action,
        title: row.title ?? local?.title ?? null,
        at: row.created_at,
        source: 'email',
        ...(row.until ? { until: row.until } : {}),
      };
      pulled += 1;
    }
    return { pulled, skipped: false };
  } catch (error) {
    logger.warn?.(`[decisions] Could not pull email decisions: ${error.message}`);
    return { pulled: 0, skipped: false, error: error.message };
  }
}
