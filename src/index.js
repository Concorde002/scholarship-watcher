#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { stdin, stdout } from 'node:process';
import { loadConfig, loadSources, paths } from './config.js';
import { fetchAllSources, fetchPageText } from './fetch-sources.js';
import { classify, mergeVerdict } from './analyze.js';
import { judgePosts } from './judge.js';
import { neverConnected, waitForNetwork } from './network.js';
import { spentThisMonth } from './paid-ai.js';
import { killRunningModels, newAiState, outOfAllowance, readPagesWithLlm, reviewWithLlm } from './llm.js';
import { acquireLock, lockForRun, MAX_LOCK_MS } from './lock.js';
import { judgeKey, loadJudged, loadQueue, markJudged, saveJudged, saveQueue } from './triage.js';
import { evaluateHistory, historyHotIds, loadHistory } from './history.js';
import { sourceHealth } from './source-health.js';
import { dateKey, fingerprint, itemId, mapLimit, similarTitles, daysUntil } from './util.js';
import { dropRejected, loadSeen, loadStore, markSeen, pruneSeen, saveSeen, saveStore, updateStore, writeDigestFiles } from './store.js';
import { prepareDigest, renderHtml, renderText, subjectFor } from './digest.js';
import { describeMailConfig, sendDigest, sendTestEmail } from './mailer.js';
import { installSchedule, keepAwake, nextRunAt, removeSchedule, runDue, scheduleStatus, startWatchdog } from './schedule.js';
import { buildSourceStatuses, lastDigestSentAt, loadStatus, recordDigestSent, saveStatus } from './status.js';
import { loadProfile } from './profile.js';
import { CHANGE_TEXT, checkCatalogPages, evaluateCatalog, loadCatalog, loadCatalogState } from './catalog.js';
import { matchItem } from './match.js';
import { personalSubject, preparePersonalDigest, programKey, renderPersonal } from './personal-digest.js';
import { ACTIONS, decide, loadDecisions, markShown, saveDecisions, syncCloudDecisions } from './decisions.js';
import { runAiKey, runSetup, runProfileOnly, ask, askHidden } from './setup.js';
import {
  closeInstagram,
  hasInstagramSession,
  instagramSessionInfo,
  loginInstagram,
  verifyInstagramSession,
} from './instagram.js';

const require = createRequire(import.meta.url);
const pkg = require('../package.json');

const HELP = `
scholarship-watcher ${pkg.version}

Usage:
  npm run run                 Fetch sources and send the daily digest
  npm run preview             Dry run: print the digest, change nothing
  npm run setup               Guided setup: your profile, email, schedule
  npm run profile             Update who the digest is for (age, country, costs)
  npm run ai-key              Save an Anthropic API key: Claude takes over when the
                              free AI is used up, within a monthly limit
  npm run dashboard           Local For-you page with Save / Applied / Later / Not for me
  npm run instagram:login     One-time Instagram login (burner recommended)
  npm run instagram:status    Verify the saved Instagram session
  npm run check-sources       Check every enabled source
  npm run catch-up            Read everything that is waiting, without sending an email
                              (after adding sources; --rounds N, --queue-only)
  npm run test-email          Send a test email
  npm run decide -- <action> <id|title>
                              save | applied | snooze | dismiss | undo
  npm run schedule            Install the daily schedule
  npm test                    Run the test suite

Options for "run":
  --dry-run                   Do not send email or save state
  --no-save                   Do not update seen/store state
  --limit N                   Only process the N newest unseen posts
  --llm                       Enable opencode AI verification for this run
  --no-llm                    Disable AI verification
  --verbose                   Log each source and classification count
  --refresh-catalog           Re-read every renowned program's official page now
  --no-catalog                Skip the renowned-program page checks
  --if-due                    Only run if today's scheduled digest has not gone out
                              yet (the installed schedule uses this hourly)

Options for "schedule":
  --time HH:MM                Daily run time (24-hour), default 08:00
  --remove                    Remove the schedule
  --status                    Show whether the schedule is installed

Options for "instagram-login":
  --no-wait                   Fail instead of waiting for manual 2FA/challenge

The watcher keeps opportunities that state full funding and show no fee, plus
free competitions, olympiads, camps and grants for school students. With
config/profile.json it checks age, nationality, school year, format and cost
against you, and adds the programs in config/programs.json. With
config/applications.json it brings back what you missed when it reopens.
`;

function log(...args) {
  console.log(`[watcher]`, ...args);
}

function logWarn(...args) {
  console.warn(`[watcher]`, ...args);
}

function newestFirst(a, b) {
  const aTime = a.publishedAt ? Date.parse(a.publishedAt) : 0;
  const bTime = b.publishedAt ? Date.parse(b.publishedAt) : 0;
  return bTime - aTime;
}

/** Rows over a source's limit were never read: say which, so the limit can be raised. */
export function logCut(results, warn = logWarn) {
  for (const result of results) {
    if (result.truncated > 0) warn(`${result.source.name}: ${result.truncated} rows cut (raise maxItems)`);
  }
}

/** One entry per address and per headline, without posts older than MAX_AGE_DAYS. */
function uniquePosts(rawItems, config, now) {
  const oldestAllowed = now.getTime() - config.maxAgeDays * 86_400_000;
  const byUrl = new Map();
  for (const item of rawItems) {
    const published = item.publishedAt ? Date.parse(item.publishedAt) : NaN;
    if (Number.isFinite(published) && published < oldestAllowed) continue;
    if (!byUrl.has(item.url)) byUrl.set(item.url, { ...item, id: itemId(item.url) });
  }
  const headlines = new Set();
  return [...byUrl.values()].filter((item) => {
    const key = fingerprint(item.title);
    if (headlines.has(key)) return false;
    headlines.add(key);
    return true;
  });
}

/**
 * Rows of an updating list come back when their date or status changes; posts are judged once.
 * The queue is not filtered by `seen`: a post the keywords let onto the list is seen, and
 * still owed its AI reading. A waiting post still in its feed is judged from the feed
 * copy, which must keep the tries and the queue date or it would wait for ever.
 */
export function notJudgedYet(unique, seen, judged, queue = loadQueue()) {
  const known = (item) => !item.edition && Boolean(seen.seen[item.id]);
  const waiting = new Map(queue.map((item) => [judgeKey(item), item]));
  const carried = (item) => {
    const queued = waiting.get(judgeKey(item));
    return queued ? { ...item, tries: queued.tries, queuedOn: queued.queuedOn } : item;
  };
  return {
    unseen: unique.filter((item) => !known(item) && !judged[judgeKey(item)]).map(carried).sort(newestFirst),
    queue: queue.filter((item) => !judged[judgeKey(item)]),
  };
}

/**
 * The AI may read a post after the keywords already listed it: a no takes it off
 * the list, and a tracked program's real name hands the row over to its card.
 */
export function secondReading(store, classified, mentions = new Map()) {
  for (const [programId, item] of mentions) {
    if (store.items[item.id]) store.items[item.id].catalogId = programId;
  }
  let dropped = dropRejected(store, classified);
  for (const item of classified) {
    const stored = store.items[item.id];
    if (!stored || stored.dropped || item.verifiedBy !== 'opencode' || item.status !== 'expired') continue;
    stored.dropped = item.reason ?? 'The AI found it has closed.';
    dropped += 1;
  }
  return dropped;
}

const DATE_DOUBTS = ['deadlineInferred', 'deadlineUnconfirmed'];

function copyDoubts(target, source) {
  for (const flag of DATE_DOUBTS) target[flag] = Boolean(source[flag]);
}

/**
 * Add finds to the store. One that is already there is updated, never made new again.
 * What the AI has read is not overwritten by a later keyword-only reading (a queued
 * post on a night without AI): that would undo its deadline, or its "no".
 */
export function storeFinds(store, accepted, now) {
  const today = dateKey(now);
  const readByAi = (item) => {
    const stored = store.items[item.id];
    if (stored?.verifiedBy !== 'opencode' || item.verifiedBy === 'opencode') return false;
    // A new edition, or a window that is over, is news again.
    return (!item.edition || item.edition === stored.edition) && !(stored.deadline && stored.deadline < today);
  };
  const fresh = [];
  for (const item of accepted) {
    if (readByAi(item)) store.items[item.id].lastSeen = today;
    else fresh.push({ ...item, announced: store.items[item.id] ? store.items[item.id].announced ?? true : false });
  }
  updateStore(store, fresh, now);
  // A guessed or ambiguous date must still be known as one tomorrow.
  for (const item of fresh) {
    const stored = store.items[item.id];
    if (stored?.deadline && stored.deadline === item.deadline) copyDoubts(stored, item);
  }
  return store;
}

/** Only rows that really are in the email count as announced; the rest stay new. */
export function markAnnounced(store, shownKeys = null) {
  const shown = shownKeys && new Set(shownKeys);
  for (const item of Object.values(store.items)) {
    if (!shown || shown.has(item.id)) item.announced = true;
  }
  return store;
}

/** Read again after the send, so a button pressed during the run is not overwritten. */
export function saveShown(shownKeys, now, { load = loadDecisions, save = saveDecisions } = {}) {
  save(markShown(load(), shownKeys, now));
}

/**
 * The "Changed on official pages" box, from the saved state: a change found by a
 * run whose email never left is still news for the next one.
 */
export function officialChanges(state, catalog, since) {
  return catalog.flatMap((entry) => {
    const row = state[entry.id];
    if (!row?.change || row.change === 'opened' || !(Date.parse(row.changedAt) > since)) return [];
    const date = row.deadline ? ` · deadline ${row.deadline}` : row.opensOn ? ` · opens ${row.opensOn}` : '';
    return [`${entry.name}: ${CHANGE_TEXT[row.change]}${date}`];
  });
}

/**
 * Send, retrying only when the server was never reached. An email built before a
 * sleep is rebuilt for the day it leaves, and one that another run has sent in
 * the meantime is not sent again.
 */
export async function sendOnce({ first, rebuild, send, startedAt, lastSentAt = lastDigestSentAt, stillLocked = () => true, retryWait, now = () => new Date() }) {
  let email = first;
  for (let attempt = 0; ; attempt += 1) {
    const at = now();
    if (dateKey(at) !== email.digest.day) email = await rebuild(at);
    const last = Date.parse(lastSentAt() ?? '');
    if (last >= startedAt.getTime() || !stillLocked()) return { email, result: null };
    const result = await send(email);
    if (result.sent || attempt >= 3 || !neverConnected(result.reason)) return { email, result };
    await retryWait(result.reason, attempt + 1);
  }
}

function rememberVerdicts({ skipped, reposts, ruled, reviewed, waiting }, judged, now) {
  markJudged(judged, skipped, 'skip', now);
  markJudged(judged, reposts, 'repost', now);
  markJudged(judged, ruled, 'rule', now);
  markJudged(judged, reviewed, 'ai', now);
  saveJudged(judged, now);
  const lost = saveQueue(waiting, now);
  if (lost) logWarn(`${lost} waiting post(s) were let go (queue full or older than 45 days). Raise LLM_LIMIT to keep up.`);
}

const FACT_FIELDS = ['minAge', 'maxAge', 'format', 'geo', 'levels', 'factsVersion', 'under18', 'ageLabel', 'programStart', 'renown', 'lane', 'kind', 'prize', 'tldr', 'opensOn', 'callState', 'nextOpens', 'lastDeadline', 'freeToEnter'];

function copyFacts(target, source) {
  for (const field of FACT_FIELDS) {
    if (source[field] !== undefined) target[field] = source[field];
  }
}

function loadProfileOrWarn() {
  try {
    return loadProfile();
  } catch (error) {
    logWarn(`config/profile.json is invalid (${error.message}). Falling back to the generic digest.`);
    return null;
  }
}

const AI_BEFORE_EMAIL_MS = 7 * 60_000;
/** Kept back from the judging for the candidate and official pages. */
const AI_FOR_PAGES_MS = 2 * 60_000;
const AFTER_SEND_MS = 25 * 60_000;
const MIN_ROUND_MS = 60_000;

const aiConfig = (config, extra) => ({
  bin: config.llmBin,
  model: config.llmModel,
  timeoutMs: config.llmTimeoutMs,
  parallel: config.llmParallel,
  paid: config.paidAi,
  onPaid: (why) => log(`${why} Going on with ${config.paidAi.model} from your Anthropic credits ($${spentThisMonth().toFixed(2)} of $${config.paidAi.monthlyUsd} spent this month).`),
  ...extra,
});

const DISK = { loadSeen, loadStore, loadJudged, loadQueue, saveSeen, saveStore, saveVerdicts: rememberVerdicts };

/** Ids whose try was counted just now: the AI was asked and gave nothing. */
function failedNow(waiting, before) {
  const tries = new Map(before.map((item) => [item.id, item.tries ?? 0]));
  return waiting.filter((item) => (item.tries ?? 0) > (tries.get(item.id) ?? 0)).map((item) => item.id);
}

/** A digest is owed. With none ever sent there is no schedule to make way for. */
function digestOwed(time = process.env.SCHEDULE_TIME || '08:00') {
  const lastSentAt = lastDigestSentAt();
  return Boolean(lastSentAt) && runDue({ time, lastSentAt }).due;
}

/**
 * Judge waiting posts in rounds, saving after each. Every round takes the lock and
 * reads the files afresh, so a digest run in between loses nothing.
 */
export async function readInRounds({
  posts = [],
  perRound,
  limit = Infinity,
  rounds = 200,
  deadlineAt = Infinity,
  tried = new Set(),
  context,
  fetchPageText: fetchPage,
  review,
  io = DISK,
  lock = () => acquireLock({ kind: 'queue' }),
  digestDue = () => false,
  pauseMs = 0,
}) {
  let fresh = posts;
  let found = 0;
  let taken = 0;
  for (let round = 1; round <= rounds && taken < limit && deadlineAt - Date.now() >= MIN_ROUND_MS; round += 1) {
    if (digestDue()) {
      log('A digest is due. Making way for it; the rest stays in the queue.');
      break;
    }
    // Long enough for a digest run that is waiting for the lock to take it.
    if (round > 1 && pauseMs) await new Promise((resolve) => setTimeout(resolve, pauseMs));
    const held = lock();
    if (!held) {
      log('Another run is going. The rest stays in the queue.');
      break;
    }
    try {
      const now = new Date();
      const seen = io.loadSeen();
      const judged = io.loadJudged();
      const store = io.loadStore();
      const all = io.loadQueue();
      // One try per post in one sitting: a post that just failed waits for another night.
      const skipped = all.filter((item) => tried.has(item.id));
      const queue = all.filter((item) => !tried.has(item.id));
      if (!fresh.length && !queue.length) break;
      const size = Math.min(perRound, limit - taken);
      const outcome = await judgePosts(fresh, { ...context, queue, judged, now, llmLimit: size, enrichLimit: size }, { fetchPageText: fetchPage, review });
      fresh = [];
      taken += size;
      const accepted = [];
      const similar = (item) => (kept) => kept.id !== item.id && similarTitles(kept.title, item.title);
      for (const item of outcome.classified.filter((entry) => entry.status === 'accepted')) {
        // One already on the list is an update of its own row, however its new name reads.
        if (store.items[item.id] || (!accepted.some(similar(item)) && !Object.values(store.items).some(similar(item)))) accepted.push(item);
      }
      const added = accepted.filter((item) => !store.items[item.id]).length;
      secondReading(store, outcome.classified, outcome.mentions);
      storeFinds(store, accepted, now);
      markSeen(seen, accepted, now);
      io.saveSeen(seen);
      io.saveStore(store);
      io.saveVerdicts({ ...outcome.verdicts, waiting: [...outcome.verdicts.waiting, ...skipped] }, judged, now);
      found += added;
      for (const id of failedNow(outcome.verdicts.waiting, [...queue, ...posts])) tried.add(id);
      log(`Round ${round}: ${outcome.stats.reviewed} read by AI, ${added} kept, ${outcome.verdicts.waiting.length + skipped.length} still waiting.`);
      if (outcome.stats.aiDown || outcome.stats.limited) {
        logWarn('The AI has stopped answering. The rest stays in the queue for another run.');
        break;
      }
      // Without the AI nothing leaves the queue beyond this round.
      if (!review) break;
    } finally {
      held.release();
    }
  }
  return found;
}

/**
 * Read everything that is waiting, in rounds, without sending an email.
 * For the first run after adding sources: thousands of posts would take the
 * nightly run weeks. Saved after every round, so it can be stopped any time.
 */
async function runCatchUp(options) {
  const config = loadConfig();
  const now = new Date();
  const profile = loadProfileOrWarn();
  const catalog = profile ? loadCatalog() : [];
  const allSources = loadSources();
  let sources = allSources.filter((source) => source.enabled);
  if (!hasInstagramSession()) sources = sources.filter((source) => source.type !== 'instagram');
  keepAwake();
  const results = options.queueOnly ? [] : await fetchAllSources(sources);
  logCut(results);
  const { unseen: posts, queue } = notJudgedYet(uniquePosts(results.flatMap((result) => result.items), config, now), loadSeen(), loadJudged());
  log(`${posts.length} new post(s) from ${sources.length} sources, ${queue.length} waiting from before.`);

  const parallel = Math.max(config.llmParallel, 6);
  const perRound = parallel * 12;
  const state = newAiState();
  const found = await readInRounds({
    posts,
    perRound,
    rounds: Number.parseInt(options.rounds ?? '', 10) || 200,
    context: { sources: new Map(allSources.map((source) => [source.id, source])), catalog, profile },
    fetchPageText,
    review: (items) => reviewWithLlm(items, aiConfig(config, { limit: perRound, parallel, state }), { log: () => {}, warn: logWarn }),
    digestDue: () => digestOwed(),
    // lockForRun looks every 2 seconds.
    pauseMs: 5000,
  });
  log(`Done: ${found} opportunities added to your list. The next email announces them.`);
}

/**
 * Before an item can reach the email, read its full page once: the store only
 * keeps 500 characters, and "you must live in Canada" is rarely in the first 500.
 */
export async function verifyCandidates(store, profile, config, { now, useLlm, deadlineAt, state, fetchPage = fetchPageText, review = reviewWithLlm }) {
  const open = Object.values(store.items).filter(
    (item) => !item.dropped && !item.catalogId && (!item.deadline || (daysUntil(item.deadline, now) ?? 0) >= 0),
  );
  const candidates = open
    // Rows only the keywords have judged get their turn too, once: "Maybe" was full of university posts.
    .filter((item) => (!item.pageCheckedAt || (useLlm && !item.tldr && !item.aiReadAt)) && matchItem(item, profile, { now }).verdict !== 'ineligible')
    .sort((a, b) => Number(Boolean(a.pageCheckedAt)) - Number(Boolean(b.pageCheckedAt)) || String(b.firstSeen ?? '').localeCompare(String(a.firstSeen ?? '')))
    .slice(0, config.verifyLimit);
  if (!candidates.length) return { checked: 0, dropped: 0 };

  let dropped = 0;
  const pages = new Map();
  await mapLimit(candidates, 4, async (item) => {
    const social = item.sourceType === 'instagram' || item.sourceType === 'telegram';
    const url = social ? item.applyUrl : item.url;
    let pageText = '';
    if (url) {
      try {
        pageText = await fetchPage(url);
      } catch {
        pageText = '';
      }
    }
    // The post's own date says which year a bare "15 December" meant.
    const again = classify({ title: item.title, summary: item.summary, pageText, publishedAt: item.publishedAt, firstSeen: item.firstSeen }, { now });
    copyFacts(item, again);
    if (!item.deadline && again.deadline) item.deadline = again.deadline;
    if (again.deadline && item.deadline === again.deadline) copyDoubts(item, again);
    if (!item.eventDate && again.eventDate) item.eventDate = again.eventDate;
    // Free contests never say "fully funded": the keyword rule does not apply to them.
    if (pageText && (again.status === 'expired' || (again.status === 'rejected' && item.lane !== 'open'))) {
      item.dropped = again.reason;
      dropped += 1;
    }
    item.pageCheckedAt = dateKey(now);
    if (pageText) pages.set(item.id, pageText);
  });

  if (useLlm) {
    const pool = candidates.filter((item) => !item.dropped && (pages.has(item.id) || !item.tldr));
    if (pool.length) {
      const verdicts = await review(
        pool.map((item) => ({ ...item, pageText: pages.get(item.id) })),
        aiConfig(config, { limit: config.llmLimit, deadlineAt, state }),
        { log, warn: logWarn },
      );
      for (const item of pool) {
        const verdict = verdicts.get(item.id);
        // Not asked for lack of time or allowance: check it again next run.
        if (!verdict && verdicts.limited) item.pageCheckedAt = null;
        if (!verdict) continue;
        const foundFree = item.lane === 'open' && item.verifiedBy === 'opencode';
        const merged = mergeVerdict(item, verdict);
        copyFacts(item, merged);
        item.aiReadAt = dateKey(now);
        // No date means the AI turned a guessed one down: it must not survive, nor its label.
        if (item.deadline && !merged.deadline) item.deadlineLabel = null;
        item.deadline = merged.deadline ?? null;
        copyDoubts(item, merged);
        if (merged.eventDate) item.eventDate = merged.eventDate;
        item.verifiedBy = 'opencode';
        if (merged.status === 'rejected' && !(merged.unstated && foundFree)) {
          item.dropped = merged.reason;
          dropped += 1;
        }
      }
    }
  }
  return { checked: candidates.length, dropped };
}

function localStamp(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

async function commandRun(options) {
  const config = loadConfig();
  const startedAt = new Date();
  const time = options.time || process.env.SCHEDULE_TIME || '08:00';
  startWatchdog(MAX_LOCK_MS, () => {
    logWarn('This run has gone on far too long. Ending it; the next hourly check starts again.');
    killRunningModels();
    process.exit(1);
  });
  if (options.ifDue) {
    const check = runDue({ time, lastSentAt: lastDigestSentAt(), now: startedAt });
    if (!check.due) {
      log(`${localStamp(startedAt)} · digest already sent ${localStamp(check.last)} · next after ${localStamp(nextRunAt(time, startedAt))}`);
      return;
    }
    log(`${localStamp(startedAt)} · digest due for ${localStamp(check.slot)}${check.last ? ` (last sent ${localStamp(check.last)})` : ''}`);
    const network = await waitForNetwork(['smtp.gmail.com', 'opportunitydesk.org', 'cloudflare.com'], {
      onWait: () => log('No internet. Waiting for the connection…'),
    });
    if (!network.online) {
      log('Still no internet. The next hourly check tries again; nothing was lost.');
      return;
    }
    if (network.waitedMs > 1000) log(`Back online after ${Math.round(network.waitedMs / 60_000)} min.`);
  }
  keepAwake();
  let lock = null;
  if (!options.dryRun) {
    lock = await lockForRun();
    if (!lock) {
      log('Another run is already going. Nothing to do.');
      return;
    }
  }
  let followUp = null;
  try {
    // The run we waited for may have sent it.
    if (options.ifDue && !runDue({ time, lastSentAt: lastDigestSentAt() }).due) log('Today\'s digest has gone out meanwhile.');
    else followUp = await buildAndSend(options, config, { startedAt, time, lock });
  } finally {
    lock?.release();
  }
  // The email is out and everything is saved: go on with the queue for the next one.
  if (followUp) await followUp();
}

/** @returns {Promise<(() => Promise<void>)|null>} what is left to do once the lock is free */
async function buildAndSend(options, config, { startedAt, time, lock }) {
  let useLlm = options.llm ? true : options.noLlm ? false : config.useLlm;
  if (useLlm && config.llmModel && !/^[^/\s]+\/[^/\s]+/.test(config.llmModel)) {
    logWarn(`OPENCODE_MODEL "${config.llmModel}" is not in provider/model form. Skipping AI review for this run.`);
    useLlm = false;
  }
  const allSources = loadSources();
  let instagramSkipped = false;
  let sources = allSources.filter((source) => source.enabled);
  const profile = loadProfileOrWarn();
  const catalog = profile ? loadCatalog() : [];
  if (profile) log(`Profile loaded: matching against your age, nationality, school year and format. ${catalog.length} renowned programs in the catalog.`);

  if (sources.some((source) => source.type === 'instagram') && !hasInstagramSession()) {
    logWarn('Instagram sources skipped: no saved session. Run `npm run instagram:login` once.');
    instagramSkipped = true;
    sources = sources.filter((source) => source.type !== 'instagram');
  }

  const now = new Date();
  const mailStatus = describeMailConfig(config.mail);
  const emailStatus = {
    configured: mailStatus.configured,
    sent: false,
    to: config.mail.to || null,
    transport: mailStatus.transport ?? null,
    error: null,
    at: null,
  };

  if (sources.length === 0) throw new Error('No enabled sources in config/sources.json');

  log(`Checking ${sources.length} sources for ${now.toLocaleDateString('en-GB')}…`);

  const results = await fetchAllSources(sources);
  logCut(results);
  const errors = results.filter((result) => result.error);

  for (const result of results) {
    if (options.verbose) {
      const detail = result.error ? `ERROR ${result.error}` : `${result.items.length} items`;
      console.log(`  ${result.error ? '✗' : '✓'} ${result.source.name} — ${detail} (${result.ms}ms)`);
    }
  }
  if (errors.length) {
    logWarn(`${errors.length} source(s) failed:`);
    for (const result of errors) logWarn(`  ${result.source.name}: ${result.error}`);
  }

  // A source that quietly stops returning posts is a blind spot: say so in the email.
  const health = sourceHealth(results, { now, save: !options.dryRun });
  if (health.silent.length) logWarn(`Silent for a week or more: ${health.silent.join(', ')}`);

  const rawItems = results.flatMap((result) => result.items);
  const unique = uniquePosts(rawItems, config, now);
  const seen = loadSeen();
  const store = loadStore();
  const judged = loadJudged();
  const { unseen, queue } = notJudgedYet(unique, seen, judged);
  let fresh = unseen;

  // Suppress the same program arriving from another source with a new URL,
  // but only for recent, still-open items so annual editions are not lost.
  const recentTitles = Object.values(store.items).filter((entry) => {
    if (!entry.firstSeen) return false;
    const age = (now.getTime() - Date.parse(`${entry.firstSeen}T00:00:00`)) / 86_400_000;
    const open = !entry.deadline || (daysUntil(entry.deadline, now) ?? 0) >= 0;
    return age <= 21 && open;
  });
  if (options.limit) {
    const limit = Number.parseInt(options.limit, 10);
    if (Number.isFinite(limit) && limit > 0) fresh = fresh.slice(0, limit);
  }

  log(
    `${rawItems.length} posts fetched · ${unique.length} unique · ${unseen.length} new · ${unique.length - unseen.length} already judged · ${queue.length} waiting from before`,
  );

  const aiState = newAiState();
  const aiDeadline = Date.now() + AI_BEFORE_EMAIL_MS;
  const judgeDeadline = profile ? aiDeadline - AI_FOR_PAGES_MS : aiDeadline;
  const outcome = await judgePosts(
    fresh,
    {
      queue,
      judged,
      sources: new Map(allSources.map((source) => [source.id, source])),
      catalog,
      profile,
      now,
      llmLimit: config.llmLimit,
      enrichLimit: config.enrichLimit,
    },
    {
      fetchPageText,
      review: useLlm
        ? (items) =>
            reviewWithLlm(items, aiConfig(config, { limit: config.llmLimit, deadlineAt: judgeDeadline, state: aiState }), { log, warn: logWarn })
        : null,
    },
  );
  const { classified } = outcome;
  log(
    `${outcome.stats.new} to judge: ${outcome.stats.skipped} not opportunities · ${outcome.stats.reposts} reposts · ${outcome.stats.pagesRead} pages read · ${outcome.stats.reviewed} reviewed by AI · ${outcome.stats.waiting} wait for the next run`,
  );
  if (outcome.stats.aiDown) logWarn('The AI review gave no answers tonight. Keyword verdicts were used and the posts stay in the queue.');
  if (outcome.verdicts.waiting.length > 10 * config.llmLimit) {
    logWarn(`${outcome.verdicts.waiting.length} posts are waiting and LLM_LIMIT is ${config.llmLimit}. Raise it (or remove it from .env) to keep up.`);
  }

  let acceptedToday = classified.filter((item) => item.status === 'accepted');

  if (recentTitles.length) {
    const before = acceptedToday.length;
    acceptedToday = acceptedToday.filter(
      (item) => store.items[item.id] || !recentTitles.some((entry) => entry.id !== item.id && similarTitles(entry.title, item.title)),
    );
    if (acceptedToday.length !== before) {
      log(`${before - acceptedToday.length} match(es) already in the recent store were skipped.`);
    }
  }

  // The same program often arrives from several aggregators. Keep the best
  // entry (AI-verified, then has a deadline, then highest confidence).
  const rank = (item) => [
    item.verifiedBy === 'opencode' ? 0 : 1,
    item.deadline ? 0 : 1,
    -(item.confidence ?? 0),
    item.deadline ?? '9999-12-31',
  ];
  acceptedToday.sort((a, b) => {
    const left = rank(a);
    const right = rank(b);
    for (let index = 0; index < left.length; index += 1) {
      if (left[index] < right[index]) return -1;
      if (left[index] > right[index]) return 1;
    }
    return 0;
  });

  const dedupedAccepted = [];
  for (const item of acceptedToday) {
    if (dedupedAccepted.some((kept) => similarTitles(kept.title, item.title))) continue;
    dedupedAccepted.push(item);
  }
  if (dedupedAccepted.length !== acceptedToday.length) {
    log(`${acceptedToday.length - dedupedAccepted.length} cross-source duplicate match(es) merged.`);
  }
  acceptedToday = dedupedAccepted;

  const rejectedCount = classified.filter(
    (item) => item.status === 'rejected' || item.status === 'expired',
  ).length;
  const reviewCount = classified.filter((item) => item.status === 'review').length;

  if (options.verbose) {
    for (const item of classified) {
      console.log(
        `  [${item.status}] ${item.title.slice(0, 80)} — ${item.reason ?? ''}`,
      );
    }
  }

  log(
    `${acceptedToday.length} fully funded match(es) · ${rejectedCount} rejected (fee/partial/unfunded/expired) · ${reviewCount} need manual review`,
  );

  const storeCopy = structuredClone(store);
  const takenBack = secondReading(storeCopy, classified, outcome.mentions);
  if (takenBack) log(`${takenBack} earlier keyword match(es) taken back after the AI read them.`);
  storeFinds(storeCopy, acceptedToday, now);
  // New in this email: tonight's finds and anything found earlier that no email has mentioned.
  const newIds = new Set(Object.values(storeCopy.items).filter((item) => item.announced === false && !item.dropped).map((item) => item.id));

  const audienceFilters = {
    under18: config.under18Only,
    conferencesOnly: config.onlyConferences,
    strict: config.under18Strict,
  };

  const stats = {
    sourceCount: sources.length,
    sourceErrors: errors.length,
    scanned: unique.length,
    rejected: rejectedCount,
    review: reviewCount,
    acceptedToday: acceptedToday.length,
  };
  const persist = !options.dryRun && !options.noSave;
  let decisions = null;
  let history = [];
  let catalogState = {};
  let catalogChecked = 0;
  if (profile) {
    decisions = loadDecisions();
    const synced = await syncCloudDecisions(decisions, { logger: { warn: logWarn } });
    if (synced.pulled) log(`Pulled ${synced.pulled} decision(s) you made from the email.`);
    // Saved now: after the send only the shown rows are added to a freshly read copy.
    if (persist && synced.pulled) saveDecisions(decisions);
    const verified = await verifyCandidates(storeCopy, profile, config, { now, useLlm, deadlineAt: aiDeadline, state: aiState });
    if (verified.checked) {
      log(`Re-read ${verified.checked} candidate page(s) against your profile; ${verified.dropped} dropped (fee or not fully funded on the full page).`);
    }
    history = loadHistory({ warn: logWarn });
    if (!options.noCatalog && catalog.length) {
      // Read daily: programs you started, saved or want another go at, and those in tonight's posts.
      const saved = Object.entries(decisions.items).filter(([key, record]) => key.startsWith('p:') && record.action === 'save').map(([key]) => key.slice(2));
      const checked = await checkCatalogPages(catalog, {
        fetchPageText: (url) => fetchPageText(url, { max: 30_000 }),
        now,
        maxAgeDays: config.catalogCheckDays,
        force: options.refreshCatalog,
        save: !options.dryRun,
        hot: new Set([...historyHotIds(history, catalog), ...saved, ...outcome.mentions.keys()]),
        mentions: outcome.mentions,
        readPages: useLlm
          ? (pages) => readPagesWithLlm(pages, aiConfig(config, { limit: config.llmPageLimit, deadlineAt: aiDeadline, state: aiState }), { log, warn: logWarn }, now)
          : null,
        logger: { log: (...args) => log(...args) },
      });
      catalogState = checked.state;
      catalogChecked = checked.checked;
    } else if (catalog.length) {
      catalogState = loadCatalogState();
    }
  }
  const sentBefore = Date.parse(lastDigestSentAt() ?? '') || startedAt.getTime() - 7 * 86_400_000;

  /** The whole email as of `at`: rebuilt if the computer slept into another day. */
  const buildEmail = (at) => {
    let digest;
    if (profile) {
      const evaluated = evaluateCatalog(catalog, profile, { now: at, state: catalogState });
      digest = preparePersonalDigest({
        now: at,
        profile,
        accepted: Object.values(storeCopy.items),
        newIds,
        catalog: evaluated,
        history: evaluateHistory(history, evaluated, { now: at }),
        decisions: persist ? loadDecisions() : decisions,
        changes: officialChanges(catalogState, catalog, sentBefore),
        stats: { ...stats, catalogChecked, waiting: outcome.stats.waiting, silentSources: health.silent },
      });
    } else {
      digest = prepareDigest({ now: at, accepted: Object.values(storeCopy.items), newIds, filters: audienceFilters, stats });
    }
    const personal = digest.mode === 'personal';
    // The generic digest lists everything it has, so it names no keys.
    const rendered = personal ? renderPersonal(digest) : { html: renderHtml(digest), text: renderText(digest), shownKeys: null };
    return { digest, subject: personal ? personalSubject(digest) : subjectFor(digest), ...rendered };
  };
  const writeFiles = (email) => {
    const files = writeDigestFiles(email.digest.day, email.text, email.html, { preview: options.dryRun });
    log(`Digest written to ${files.html}`);
    return email;
  };

  let email = buildEmail(new Date());
  let { digest } = email;
  if (profile) {
    log(
      `For you: ${digest.counts.dueSoon} due soon · ${digest.counts.new} new · ${digest.counts.list} on your list · ${digest.counts.upcoming} coming up · ${digest.counts.hidden} hidden by you · ${Object.values(digest.counts.dropped).reduce((a, b) => a + b, 0)} fully funded filtered out.`,
    );
  }

  if (digest.audience?.active) {
    log(
      `Audience filter: ${digest.audience.label} · ${digest.counts.filteredOut} of ${digest.counts.available} stored item(s) hidden.`,
    );
  }

  const scheduleTime = process.env.SCHEDULE_TIME || '08:00';
  const writeRunStatus = () => {
    saveStatus({
      kind: 'run',
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt.getTime(),
      scheduleTime,
      nextRunAt: nextRunAt(scheduleTime).toISOString(),
      counts: {
        fetched: rawItems.length,
        unique: unique.length,
        unseen: unseen.length,
        processed: fresh.length,
        accepted: acceptedToday.length,
        rejected: rejectedCount,
        review: reviewCount,
        sourceErrors: errors.length,
      },
      sources: buildSourceStatuses(allSources, results, { instagramSkipped }),
      email: emailStatus,
      digestDay: digest.day,
    });
  };

  if (digest.empty && !config.sendEmpty) {
    emailStatus.error = 'No matches and SEND_EMPTY is off';
    emailStatus.sent = null;
    writeRunStatus();
    if (!options.dryRun) recordDigestSent({ day: digest.day, how: 'nothing-to-send' });
    log('No matches today and SEND_EMPTY is off. Nothing sent.');
    return null;
  }

  writeFiles(email);

  if (options.dryRun) {
    console.log(`\n${email.text}\n`);
    log('Dry run: no email sent, no state saved.');
    return null;
  }

  if (mailStatus.configured) {
    const sent = await sendOnce({
      first: email,
      rebuild: (at) => writeFiles(buildEmail(at)),
      send: ({ subject, html, text }) => sendDigest({ subject, html, text }, config.mail),
      startedAt,
      stillLocked: () => lock.held(),
      retryWait: async (reason, attempt) => {
        logWarn(`Mail server not reachable (${reason}). Trying again.`);
        await waitForNetwork(['smtp.gmail.com', 'cloudflare.com'], { maxMs: 10 * 60_000 });
        await new Promise((resolve) => setTimeout(resolve, attempt * 10_000));
      },
    });
    email = sent.email;
    ({ digest } = email);
    const { result } = sent;
    if (!result) {
      log('Another run has taken over this digest. Not sending a second one.');
      return null;
    }
    emailStatus.at = new Date().toISOString();
    if (!result.sent) {
      emailStatus.error = result.reason;
      writeRunStatus();
      logWarn(`Email failed: ${result.reason}`);
      // Keep tonight's reading; the next email that gets through announces it.
      if (!options.noSave) {
        markSeen(seen, acceptedToday, now);
        saveSeen(seen);
        rememberVerdicts(outcome.verdicts, judged, now);
        saveStore(storeCopy);
      }
      logWarn('Nothing was lost: the next run sends these as new.');
      process.exitCode = 1;
      return null;
    }
    emailStatus.sent = true;
    emailStatus.transport = result.transport;
    recordDigestSent({ sentAt: emailStatus.at, day: digest.day, how: 'email' });
    log(`Email sent to ${config.mail.to} via ${result.transport}.`);
  } else {
    emailStatus.error = mailStatus.reason;
    recordDigestSent({ day: digest.day, how: 'local' });
    logWarn(`No email configured (${mailStatus.reason}). Local mode: digest written only.`);
    console.log(`\n${email.text}\n`);
  }

  if (options.noSave) {
    writeRunStatus();
    log('--no-save: state not updated.');
    return null;
  }

  if (!mailStatus.configured && !config.saveWithoutEmail) {
    writeRunStatus();
    log('No email configured: state not advanced, so the backlog is not lost. Run `npm run setup`.');
    return null;
  }

  writeRunStatus();
  if (decisions) saveShown(email.shownKeys ?? [], new Date());
  markSeen(seen, acceptedToday, now);
  pruneSeen(seen, now);
  saveSeen(seen);
  rememberVerdicts(outcome.verdicts, judged, now);
  markAnnounced(storeCopy, email.shownKeys);
  saveStore(storeCopy);
  log(`Saved state. ${acceptedToday.length} new item(s) marked as seen.`);

  if (
    /^(1|true|yes)$/i.test(process.env.PUBLISH_CLOUD || '') &&
    process.env.CLOUD_URL &&
    process.env.CLOUD_ADMIN_SECRET
  ) {
    try {
      execFileSync(process.execPath, [join(paths.root, 'scripts', 'publish-cloud.mjs')], {
        stdio: 'inherit',
        env: process.env,
      });
      log('Published the updated list to the hosted watchlist.');
    } catch (error) {
      logWarn(`Cloud publish failed: ${error.message}`);
    }
  }

  if (/^(1|true|yes)$/i.test(process.env.MAIL_SUBSCRIBERS || '') && digest.mode === 'personal' && !config.mailSubscribersPersonal) {
    logWarn('MAIL_SUBSCRIBERS is on, but this digest is tailored to your profile. Not sending it to subscribers (set MAIL_SUBSCRIBERS_PERSONAL=true to override).');
  } else if (/^(1|true|yes)$/i.test(process.env.MAIL_SUBSCRIBERS || '') && process.env.CLOUD_URL) {
    try {
      execFileSync(process.execPath, [join(paths.root, 'scripts', 'mail-subscribers.mjs')], {
        stdio: 'inherit',
        env: process.env,
      });
    } catch (error) {
      logWarn(`Mailing-list send failed: ${error.message}`);
    }
  }

  if (!useLlm || outOfAllowance(aiState) || !outcome.verdicts.waiting.length) return null;
  return async () => {
    const deadlineAt = Date.now() + AFTER_SEND_MS;
    const state = newAiState();
    const perRound = 10 * config.llmParallel;
    log('Reading more of the queue for the next email…');
    const found = await readInRounds({
      perRound,
      limit: config.llmLimit,
      deadlineAt,
      tried: new Set(failedNow(outcome.verdicts.waiting, [...queue, ...fresh])),
      // The time this run was scheduled with, which .env need not repeat.
      digestDue: () => digestOwed(time),
      context: { sources: new Map(allSources.map((source) => [source.id, source])), catalog, profile },
      fetchPageText,
      review: (items) => reviewWithLlm(items, aiConfig(config, { limit: perRound, deadlineAt, state }), { log, warn: logWarn }),
    });
    log(`${found} more found. The next email announces them.`);
  };
}

async function commandCheckSources(options) {
  const startedAt = new Date();
  const allSources = loadSources();
  let instagramSkipped = false;
  let selected = allSources.filter((source) => source.enabled);

  if (selected.some((source) => source.type === 'instagram') && !hasInstagramSession()) {
    logWarn('Instagram sources skipped: no saved session. Run `npm run instagram:login` once.');
    instagramSkipped = true;
    selected = selected.filter((source) => source.type !== 'instagram');
  }

  log(`Checking ${selected.length} source(s)…`);
  const results = await fetchAllSources(selected);

  for (const result of results) {
    const status = result.error ? '✗' : '✓';
    const detail = result.error ? result.error : `${result.items.length} items`;
    console.log(`${status} ${result.source.name.padEnd(36)} ${detail} (${result.ms}ms)`);
  }

  const disabled = allSources.filter((source) => !source.enabled);
  if (disabled.length) {
    console.log('\nDisabled sources:');
    for (const source of disabled) {
      console.log(`- ${source.name}: ${source.note ?? 'disabled'}`);
    }
  }

  const previous = loadStatus();
  const previousRun =
    previous?.kind === 'run'
      ? {
          finishedAt: previous.finishedAt,
          startedAt: previous.startedAt,
          counts: previous.counts,
          email: previous.email,
          digestDay: previous.digestDay,
        }
      : previous?.lastRun ?? null;
  const scheduleTime = process.env.SCHEDULE_TIME || '08:00';

  saveStatus({
    kind: 'check',
    startedAt: startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt.getTime(),
    scheduleTime,
    nextRunAt: nextRunAt(scheduleTime).toISOString(),
    counts: {
      fetched: results.reduce((total, result) => total + result.items.length, 0),
      sourceErrors: results.filter((result) => result.error).length,
    },
    sources: buildSourceStatuses(allSources, results, { instagramSkipped }),
    email: previousRun?.email ?? previous?.email ?? null,
    digestDay: previousRun?.digestDay ?? previous?.digestDay ?? null,
    lastRun: previousRun,
  });

  const enabledResults = results.filter((result) => result.source.enabled);
  if (enabledResults.length && enabledResults.every((result) => result.error)) {
    process.exitCode = 1;
  }
}

async function commandDecide(positionals) {
  const [action, ...rest] = positionals;
  const query = rest.join(' ').trim();
  if (!ACTIONS.includes(action) || !query) {
    throw new Error(`Usage: npm run decide -- <${ACTIONS.join('|')}> <id or part of the title>`);
  }
  const store = loadStore();
  const candidates = [
    ...Object.values(store.items).map((item) => ({ key: item.id, title: item.title })),
    ...loadCatalog().map((entry) => ({ key: programKey(entry.id), title: entry.name })),
  ];
  const exact = candidates.find((candidate) => candidate.key === query || candidate.key === `p:${query}`);
  const matches = exact ? [exact] : candidates.filter((candidate) => candidate.title.toLowerCase().includes(query.toLowerCase()));
  if (!matches.length) throw new Error(`Nothing matches "${query}".`);
  if (matches.length > 1) {
    console.log(`"${query}" matches ${matches.length} items. Use the id:`);
    for (const match of matches.slice(0, 15)) console.log(`  ${match.key.padEnd(40)} ${match.title.slice(0, 80)}`);
    process.exitCode = 1;
    return;
  }
  const decisions = loadDecisions();
  const record = decide(decisions, matches[0].key, action, { title: matches[0].title, source: 'cli' });
  saveDecisions(decisions);
  log(record ? `${matches[0].title}: ${action}${record.until ? ` until ${record.until}` : ''}.` : `${matches[0].title}: back on your list.`);
}

async function commandTestEmail() {
  const config = loadConfig();
  const status = describeMailConfig(config.mail);
  if (!status.configured) {
    throw new Error(`Email is not configured: ${status.reason}. Run npm run setup.`);
  }
  const result = await sendTestEmail(config.mail);
  if (!result.sent) throw new Error(`Test email failed: ${result.reason}`);
  log(`Test email sent to ${config.mail.to} via ${result.transport}.`);
}

async function commandInstagramLogin(options) {
  let username = process.env.IG_USERNAME?.trim() || '';
  let password = process.env.IG_PASSWORD || '';
  const code = process.env.IG_2FA_CODE?.trim() || '';
  let rl = null;

  if (!username || !password) {
    rl = createInterface({ input: stdin, output: stdout });
    if (!username) username = await ask(rl, 'Instagram username or email');
    if (!password) password = await askHidden(rl, 'Instagram password (input hidden): ');
  }

  try {
    const result = await loginInstagram({
      username,
      password,
      code,
      waitForManual: !options.noWait,
      headless: false,
    });
    log(`Instagram login OK for ${result.username}. ${result.posts} recent posts visible.`);
    log('Session saved in data/instagram/ (gitignored, mode 700).');
  } finally {
    if (rl) rl.close();
  }
}

async function commandInstagramStatus() {
  const info = instagramSessionInfo();
  if (!info) throw new Error('No Instagram session saved. Run: npm run instagram:login');
  const result = await verifyInstagramSession();
  log(
    `Instagram session OK (${result.posts} posts visible, saved ${info.loggedInAt}).` +
      (result.bioLink ? ' Bio link found.' : ''),
  );
}

async function commandSchedule(options) {
  if (options.remove) {
    const result = removeSchedule();
    log(`Schedule removed (${result.platform}).`);
    return;
  }
  if (options.status) {
    const status = scheduleStatus();
    log(
      status.installed
        ? `Schedule installed${status.loaded ? ' and loaded' : ' but not loaded'}: ${status.file}`
        : 'Schedule is not installed.',
    );
    return;
  }

  const config = loadConfig();
  const time = options.time || process.env.SCHEDULE_TIME || '08:00';
  const result = installSchedule({ time });
  log(
    result.loaded
      ? `Daily schedule installed for ${result.time} (${result.file}).`
      : `Schedule written to ${result.file}, but not confirmed by launchctl.`,
  );
  log(`It checks every hour and at login, and sends once a day after ${result.time}: a run missed while the computer was off, asleep or offline goes out later.`);
  log(`Send one now with: ${result.command}`);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'dry-run': { type: 'boolean', default: false },
      'no-save': { type: 'boolean', default: false },
      'no-llm': { type: 'boolean', default: false },
      'no-wait': { type: 'boolean', default: false },
      'refresh-catalog': { type: 'boolean', default: false },
      'no-catalog': { type: 'boolean', default: false },
      'if-due': { type: 'boolean', default: false },
      llm: { type: 'boolean', default: false },
      limit: { type: 'string' },
      verbose: { type: 'boolean', short: 'v', default: false },
      all: { type: 'boolean', default: false },
      time: { type: 'string' },
      rounds: { type: 'string' },
      'queue-only': { type: 'boolean', default: false },
      remove: { type: 'boolean', default: false },
      status: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
      version: { type: 'boolean', default: false },
    },
  });

  if (values.version) {
    console.log(pkg.version);
    return;
  }

  const command = positionals[0] ?? 'run';
  if (values.help || command === 'help') {
    console.log(HELP.trim());
    return;
  }

  // The models run in their own process groups, so an interrupted run has to end them itself.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => process.exit(130));

  const options = {
    dryRun: values['dry-run'],
    noSave: values['no-save'],
    noLlm: values['no-llm'],
    noWait: values['no-wait'],
    refreshCatalog: values['refresh-catalog'],
    noCatalog: values['no-catalog'],
    ifDue: values['if-due'],
    llm: values.llm,
    limit: values.limit,
    verbose: values.verbose,
    all: values.all,
    time: values.time,
    remove: values.remove,
    status: values.status,
  };

  try {
    switch (command) {
      case 'run':
        await commandRun(options);
        break;
      case 'catch-up':
        await runCatchUp({ rounds: values.rounds, queueOnly: values['queue-only'] });
        break;
      case 'setup':
        await runSetup();
        break;
      case 'ai-key':
        await runAiKey();
        break;
      case 'profile':
        await runProfileOnly();
        break;
      case 'instagram-login':
        await commandInstagramLogin(options);
        break;
      case 'instagram-status':
        await commandInstagramStatus();
        break;
      case 'check-sources':
      case 'sources':
        await commandCheckSources(options);
        break;
      case 'test-email':
        await commandTestEmail();
        break;
      case 'decide':
        await commandDecide(positionals.slice(1));
        break;
      case 'schedule':
        await commandSchedule(options);
        break;
      default:
        throw new Error(`Unknown command "${command}". Run with --help for usage.`);
    }
  } finally {
    await closeInstagram();
  }
}

/** True when started as a program (also through the npm link), false when a test imports it. */
function isEntry() {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isEntry()) {
  main()
    .catch((error) => {
      console.error(`[watcher] Error: ${error.message}`);
      if (process.env.DEBUG) console.error(error.stack);
      process.exitCode = 1;
    })
    // Fires only if something left behind still holds the process open.
    .finally(() => setTimeout(() => process.exit(), 15_000).unref());
}
