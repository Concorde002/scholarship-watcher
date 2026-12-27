#!/usr/bin/env node
/**
 * Test sources with the watcher's own reader: do they answer, how many items,
 * how fresh, how many look like something a school student could use?
 *
 *   npm run sources:check                 # everything in config/sources.json
 *   npm run sources:check -- file.json    # candidates: { "sources": [...] }
 *   npm run sources:check -- --json out.json
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from '../src/config.js';
import { fetchAllSources } from '../src/fetch-sources.js';
import { triage } from '../src/triage.js';

const args = process.argv.slice(2);
const jsonAt = args.indexOf('--json');
const outFile = jsonAt >= 0 ? args.splice(jsonAt, 2)[1] : null;
const file = args[0] ?? join(paths.root, 'config', 'sources.json');
const sources = JSON.parse(readFileSync(file, 'utf8')).sources.filter((source) => source.enabled !== false && source.type !== 'instagram');

const results = await fetchAllSources(sources, { sites: 16, gapMs: 400 });
const rows = results.map(({ source, items, error, truncated }) => {
  const scored = items.map((item) => ({ item, score: triage(item, source).score }));
  const dates = items.map((item) => item.publishedAt).filter(Boolean).sort();
  return {
    id: source.id,
    type: source.type,
    items: items.length,
    truncated: truncated ?? 0,
    newest: dates.at(-1)?.slice(0, 10) ?? '',
    promising: scored.filter((row) => row.score >= 4).length,
    possible: scored.filter((row) => row.score >= 0 && row.score < 4).length,
    error: error ? String(error).slice(0, 80) : '',
    samples: scored.sort((a, b) => b.score - a.score).slice(0, 3).map((row) => row.item.title.slice(0, 90)),
  };
});
rows.sort((a, b) => b.promising - a.promising || b.possible - a.possible);
for (const row of rows) {
  console.log(`${row.error ? 'FAIL' : row.items ? 'ok  ' : 'EMPTY'} ${row.id.padEnd(34)} ${row.type.padEnd(8)} ${String(row.items).padStart(4)} items  ${String(row.promising).padStart(3)} promising  ${String(row.possible).padStart(3)} possible  ${row.newest}  ${row.error || row.samples[0] || ''}${row.truncated ? `  (${row.truncated} more rows cut: raise maxItems)` : ''}`);
}
const bad = rows.filter((row) => row.error || !row.items).length;
console.log(`\n${rows.length} sources: ${rows.length - bad} give items, ${bad} do not.`);
if (outFile) writeFileSync(outFile, JSON.stringify(rows, null, 1));
