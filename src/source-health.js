/** When did each source last give us anything? Feeds die quietly. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from './config.js';
import { dateKey, daysUntil } from './util.js';

export const HEALTH_FILE = join(paths.data, 'source-health.json');
const SILENT_DAYS = 7;

export function sourceHealth(results, { now = new Date(), save = true, file = HEALTH_FILE } = {}) {
  let known = {};
  if (existsSync(file)) {
    try {
      known = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      known = {};
    }
  }
  // Offline tonight says nothing about the sources.
  if (results.length && results.every((result) => result.error)) return { silent: [], records: known };
  const today = dateKey(now);
  const next = {};
  const silent = [];
  for (const { source, items, error } of results) {
    const before = known[source.id] ?? { since: today, lastOk: null };
    const record = { since: before.since, lastOk: items.length ? today : before.lastOk, error: error ?? null };
    next[source.id] = record;
    const quiet = -(daysUntil(record.lastOk ?? record.since, now) ?? 0);
    // Searches can honestly find nothing; real sites that answer without posts are broken.
    if (!items.length && quiet >= SILENT_DAYS && !(source.quietOk && !error)) silent.push(source.name);
  }
  if (save) {
    mkdirSync(paths.data, { recursive: true });
    writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  }
  return { silent, records: next };
}
