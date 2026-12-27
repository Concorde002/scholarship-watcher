import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { dateKey, daysUntil, fingerprint } from './util.js';
import { paths } from './config.js';

const EMPTY_STORE = { version: 1, updatedAt: null, items: {} };
const EMPTY_SEEN = { version: 1, seen: {} };

function readJson(file, fallback) {
  if (!existsSync(file)) return structuredClone(fallback);
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return structuredClone(fallback);
  }
}

function writeJson(file, value) {
  mkdirSync(paths.data, { recursive: true });
  const temp = `${file}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, file);
}

export function loadStore() {
  const store = readJson(paths.store, EMPTY_STORE);
  if (!store.items || typeof store.items !== 'object') return structuredClone(EMPTY_STORE);
  return store;
}

export function loadSeen() {
  const seen = readJson(paths.seen, EMPTY_SEEN);
  if (!seen.seen || typeof seen.seen !== 'object') return structuredClone(EMPTY_SEEN);
  return seen;
}

export function saveStore(store) {
  writeJson(paths.store, store);
}

export function saveSeen(seen) {
  writeJson(paths.seen, seen);
}

/** Merge this run's accepted items into the long-lived store. */
export function updateStore(store, accepted, now = new Date()) {
  const today = dateKey(now);
  for (const item of accepted) {
    if (!item.id) continue;
    const existing = store.items[item.id];
    // A list row that reopens is a new edition: nothing dated from the old one may survive.
    const reopened = Boolean(existing && item.edition && existing.edition !== item.edition && (existing.edition || existing.deadline !== item.deadline));
    // A keyword stand-in for the AI knows less than what is stored: it must not bring back
    // a row the full page ruled out, or blank a date found there.
    if (item.provisional && existing && !reopened) {
      existing.lastSeen = today;
      continue;
    }
    const dated = (field) => (reopened ? item[field] ?? null : item[field] ?? existing?.[field] ?? null);
    store.items[item.id] = {
      id: item.id,
      title: item.title,
      url: item.url,
      summary: item.summary?.slice(0, 500) ?? '',
      sourceName: item.sourceName,
      sourceType: item.sourceType ?? existing?.sourceType ?? '',
      applyUrl: item.applyUrl ?? existing?.applyUrl ?? null,
      location: item.location ?? existing?.location ?? '',
      category: item.category ?? existing?.category ?? '',
      deadline: item.deadline ?? null,
      deadlineLabel: item.deadlineLabel ?? null,
      eventDate: dated('eventDate'),
      edition: item.edition ?? existing?.edition ?? null,
      under18: item.under18 ?? existing?.under18 ?? 'unknown',
      ageLabel: item.ageLabel ?? existing?.ageLabel ?? null,
      minAge: item.minAge ?? existing?.minAge ?? null,
      maxAge: item.maxAge ?? existing?.maxAge ?? null,
      programStart: dated('programStart'),
      format: item.format ?? existing?.format ?? null,
      geo: item.geo ?? existing?.geo ?? null,
      levels: item.levels ?? existing?.levels ?? null,
      renown: item.renown ?? existing?.renown ?? 0,
      lane: item.lane ?? existing?.lane ?? 'funded',
      kind: item.kind ?? existing?.kind ?? null,
      freeToEnter: item.freeToEnter ?? existing?.freeToEnter ?? null,
      prize: item.prize ?? existing?.prize ?? null,
      tldr: item.tldr ?? existing?.tldr ?? null,
      opensOn: dated('opensOn'),
      // Closed, open or not known (null): what the latest reading says, never an older one.
      callState: item.callState !== undefined ? item.callState : reopened ? null : existing?.callState ?? null,
      nextOpens: item.callState !== undefined ? item.nextOpens ?? null : reopened ? null : existing?.nextOpens ?? null,
      lastDeadline: item.callState !== undefined ? item.lastDeadline ?? null : reopened ? null : existing?.lastDeadline ?? null,
      catalogId: item.catalogId ?? existing?.catalogId ?? null,
      factsVersion: item.factsVersion ?? existing?.factsVersion ?? null,
      applicationFee: item.applicationFee ?? existing?.applicationFee ?? null,
      fullyFunded: item.fullyFunded ?? existing?.fullyFunded ?? null,
      pageCheckedAt: dated('pageCheckedAt'),
      aiReadAt: dated('aiReadAt'),
      // Accepted again means the earlier reason to hide it no longer holds.
      dropped: item.dropped ?? null,
      reason: item.reason,
      confidence: item.confidence,
      verifiedBy: item.verifiedBy ?? existing?.verifiedBy ?? 'heuristic',
      firstSeen: existing?.firstSeen ?? today,
      lastSeen: today,
      // false: found, but not in an email yet
      announced: item.announced ?? existing?.announced ?? true,
    };
  }

  store.updatedAt = new Date().toISOString();
  dedupeStore(store);
  pruneStore(store, now);
  return store;
}

/** The AI has now read what the keywords let through, and says no: take it off the list. */
export function dropRejected(store, classified) {
  let dropped = 0;
  for (const item of classified) {
    const stored = store.items[item.id];
    if (!stored || stored.dropped || item.status !== 'rejected' || item.verifiedBy !== 'opencode') continue;
    // An earlier reading found that it is free and for school students: a page that leaves it out does not undo that.
    if (item.unstated && stored.lane === 'open' && stored.verifiedBy === 'opencode') continue;
    stored.dropped = item.reason ?? 'Rejected by AI review.';
    dropped += 1;
  }
  return dropped;
}

/**
 * Exact-title duplicates can accumulate across days when the same post arrives
 * from Telegram and Instagram. Keep the entry with the best apply link.
 */
export function dedupeStore(store) {
  const byFingerprint = new Map();

  for (const item of Object.values(store.items)) {
    const key = fingerprint(item.title);
    const existing = byFingerprint.get(key);
    if (!existing) {
      byFingerprint.set(key, item);
      continue;
    }

    const score = (entry) =>
      (entry.applyUrl ? 2 : 0) +
      (entry.sourceType === 'instagram' ? 1 : 0) +
      Math.min(1, (entry.summary?.length ?? 0) / 1000);
    const winner = score(item) > score(existing) ? item : existing;
    const loser = winner === existing ? item : existing;

    winner.firstSeen = [winner.firstSeen, loser.firstSeen].filter(Boolean).sort()[0] ?? winner.firstSeen;
    winner.lastSeen = [winner.lastSeen, loser.lastSeen].filter(Boolean).sort().pop() ?? winner.lastSeen;
    for (const field of ['eventDate', 'location', 'category', 'applyUrl', 'sourceType', 'ageLabel']) {
      if (!winner[field] && loser[field]) winner[field] = loser[field];
    }
    if (winner.under18 === 'unknown' && loser.under18 && loser.under18 !== 'unknown') {
      winner.under18 = loser.under18;
    }
    byFingerprint.set(key, winner);
  }

  store.items = Object.fromEntries([...byFingerprint.values()].map((item) => [item.id, item]));
  return store;
}

function pruneStore(store, now) {
  for (const [id, item] of Object.entries(store.items)) {
    const deadlineAge = item.deadline ? daysUntil(item.deadline, now) : null;
    const lastSeenAge = (Date.now() - Date.parse(`${item.lastSeen}T00:00:00`)) / 86_400_000;
    const expired = deadlineAge !== null && deadlineAge < -21;
    // One that comes back next year must still be here when it does.
    const abandoned = Number.isFinite(lastSeenAge) && lastSeenAge > (item.callState === 'closed' && item.levels?.includes('high-school') ? 400 : 120);
    if (expired || abandoned) delete store.items[id];
  }
}

export function markSeen(seen, accepted, now = new Date()) {
  const today = dateKey(now);
  for (const item of accepted) {
    if (item.id) seen.seen[item.id] = today;
  }
  return seen;
}

export function pruneSeen(seen, now = new Date(), maxAgeDays = 180) {
  for (const [id, firstSeen] of Object.entries(seen.seen)) {
    const age = (Date.now() - Date.parse(`${firstSeen}T00:00:00`)) / 86_400_000;
    if (Number.isFinite(age) && age > maxAgeDays) delete seen.seen[id];
  }
  return seen;
}

export function writeDigestFiles(day, markdown, html, { preview = false } = {}) {
  mkdirSync(paths.digests, { recursive: true });
  const base = join(paths.digests, `${preview ? 'preview-' : ''}${day}`);
  writeFileSync(`${base}.md`, markdown);
  writeFileSync(`${base}.html`, html);
  return { markdown: `${base}.md`, html: `${base}.html` };
}

/** The hosted import refuses more than this in one go. */
export const HOSTED_MAX = 1000;

/**
 * What the hosted list gets: fully funded finds that are still open and that no
 * second reading threw out, newest first. Free contests stay in the personal digest.
 */
export function hostedItems(store, now = new Date()) {
  const today = dateKey(now);
  return Object.values(store.items)
    .filter((item) => item.lane !== 'open' && !item.dropped && item.callState !== 'closed' && !(item.deadline && item.deadline < today))
    .sort((a, b) => String(b.firstSeen ?? '').localeCompare(String(a.firstSeen ?? '')))
    .slice(0, HOSTED_MAX);
}
