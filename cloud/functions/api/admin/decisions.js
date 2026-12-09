import { requireAdmin } from '../../_lib/auth.js';
import { json } from '../../_lib/http.js';

/** The local watcher pulls email decisions from here on every run. */
export async function onRequestGet(context) {
  const admin = await requireAdmin(context);
  if (admin.error) return admin.error;
  const { results } = await context.env.DB.prepare(
    'SELECT item_key, action, title, until, created_at FROM decisions ORDER BY created_at ASC',
  ).all();
  return json({ decisions: results ?? [] });
}
