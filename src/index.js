#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { stdin, stdout } from 'node:process';
import { loadConfig, loadSources, paths } from './config.js';
import { fetchSource, fetchPageText } from './fetch-sources.js';
import { classify, mergeVerdict } from './analyze.js';
import { reviewWithLlm } from './llm.js';
import { dateKey, fingerprint, itemId, mapLimit, similarTitles, daysUntil } from './util.js';
import { loadSeen, loadStore, markSeen, pruneSeen, saveSeen, saveStore, updateStore, writeDigestFiles } from './store.js';
import { prepareDigest, renderHtml, renderText, subjectFor } from './digest.js';
import { describeMailConfig, sendDigest, sendTestEmail } from './mailer.js';
import { installSchedule, nextRunAt, removeSchedule, runDue, scheduleStatus } from './schedule.js';
import { buildSourceStatuses, lastDigestSentAt, loadStatus, recordDigestSent, saveStatus } from './status.js';
import { loadProfile } from './profile.js';
import { checkCatalogPages, evaluateCatalog, findProgram, loadCatalog } from './catalog.js';
import { matchItem } from './match.js';
import { personalHtml, personalSubject, personalText, preparePersonalDigest, programKey } from './personal-digest.js';
import { ACTIONS, decide, loadDecisions, markShown, saveDecisions, syncCloudDecisions } from './decisions.js';
import { runSetup, runProfileOnly, ask, askHidden } from './setup.js';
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
  npm run dashboard           Local For-you page with Save / Applied / Later / Not for me
  npm run instagram:login     One-time Instagram login (burner recommended)
  npm run instagram:status    Verify the saved Instagram session
  npm run check-sources       Check every enabled source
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

The watcher only keeps opportunities that state full funding and show no
application/registration fee. With config/profile.json it also checks age,
nationality, education level and format against you, and adds the renowned
programs in config/programs.json whose aid can cover the full cost.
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

async function enrich(items, config) {
  const targets = items
    .filter((item) => item.sourceType !== 'telegram' && item.sourceType !== 'instagram' && (item.summary?.length ?? 0) < 900)
    .slice(0, config.enrichLimit);

  let enriched = 0;
  let failed = 0;

  await mapLimit(targets, 4, async (item) => {
    try {
      item.pageText = await fetchPageText(item.url);
      if (item.pageText) {
        enriched += 1;
        item.pageCheckedAt = new Date().toISOString().slice(0, 10);
      }
    } catch {
      item.pageText = '';
      failed += 1;
    }
  });

  return { targets: targets.length, enriched, failed };
}

const FACT_FIELDS = ['minAge', 'maxAge', 'format', 'geo', 'levels', 'factsVersion', 'under18', 'ageLabel', 'programStart', 'renown'];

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

/**
 * Before an item can reach the email, read its full page once: the store only
 * keeps 500 characters, and "you must live in Canada" is rarely in the first 500.
 */
async function verifyCandidates(store, profile, config, { now, useLlm }) {
  const open = Object.values(store.items).filter(
    (item) => !item.dropped && !item.catalogId && (!item.deadline || (daysUntil(item.deadline, now) ?? 0) >= 0),
  );
  const candidates = open
    .filter((item) => !item.pageCheckedAt && matchItem(item, profile, { now }).verdict !== 'ineligible')
    .sort((a, b) => String(b.firstSeen ?? '').localeCompare(String(a.firstSeen ?? '')))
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
        pageText = await fetchPageText(url);
      } catch {
        pageText = '';
      }
    }
    const again = classify({ title: item.title, summary: item.summary, pageText }, { now });
    copyFacts(item, again);
    if (!item.deadline && again.deadline) item.deadline = again.deadline;
    if (!item.eventDate && again.eventDate) item.eventDate = again.eventDate;
    if (pageText && (again.status === 'rejected' || again.status === 'expired')) {
      item.dropped = again.reason;
      dropped += 1;
    }
    item.pageCheckedAt = dateKey(now);
    if (pageText) pages.set(item.id, pageText);
  });

  if (useLlm) {
    const pool = candidates.filter((item) => !item.dropped && pages.has(item.id));
    if (pool.length) {
      const verdicts = await reviewWithLlm(
        pool.map((item) => ({ ...item, pageText: pages.get(item.id) })),
        { bin: config.llmBin, model: config.llmModel, timeoutMs: config.llmTimeoutMs, limit: config.llmLimit },
        { log, warn: logWarn },
      );
      for (const item of pool) {
        const verdict = verdicts.get(item.id);
        if (!verdict) continue;
        const merged = mergeVerdict(item, verdict);
        copyFacts(item, merged);
        if (merged.deadline) item.deadline = merged.deadline;
        if (merged.eventDate) item.eventDate = merged.eventDate;
        item.verifiedBy = 'opencode';
        if (merged.status === 'rejected') {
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
  if (options.ifDue) {
    const time = options.time || process.env.SCHEDULE_TIME || '08:00';
    const check = runDue({ time, lastSentAt: lastDigestSentAt(), now: startedAt });
    if (!check.due) {
      log(`${localStamp(startedAt)} · digest already sent ${localStamp(check.last)} · next after ${localStamp(nextRunAt(time, startedAt))}`);
      return;
    }
    log(`${localStamp(startedAt)} · digest due for ${localStamp(check.slot)}${check.last ? ` (last sent ${localStamp(check.last)})` : ''}`);
  }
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

  const results = await mapLimit(sources, 4, fetchSource);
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

  const rawItems = results.flatMap((result) => result.items);
  const oldestAllowed = now.getTime() - config.maxAgeDays * 86_400_000;

  const freshEnough = rawItems.filter((item) => {
    if (!item.publishedAt) return true;
    const published = Date.parse(item.publishedAt);
    return !Number.isFinite(published) || published >= oldestAllowed;
  });

  const byUrl = new Map();
  for (const item of freshEnough) {
    if (!byUrl.has(item.url)) byUrl.set(item.url, { ...item, id: itemId(item.url) });
  }

  const seenFingerprints = new Set();
  let unique = [];
  for (const item of byUrl.values()) {
    const fp = fingerprint(item.title);
    if (seenFingerprints.has(fp)) continue;
    seenFingerprints.add(fp);
    unique.push(item);
  }

  const seen = loadSeen();
  const seenIds = new Set(Object.keys(seen.seen));
  const store = loadStore();
  const unseen = unique.filter((item) => !seenIds.has(item.id));
  unseen.sort(newestFirst);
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
    `${rawItems.length} posts fetched · ${unique.length} unique · ${unseen.length} unseen · ${unique.length - unseen.length} already seen${fresh.length !== unseen.length ? ` · processing ${fresh.length}` : ''}`,
  );

  const enrichStats = await enrich(fresh, config);
  if (enrichStats.targets > 0) {
    log(`Read ${enrichStats.enriched}/${enrichStats.targets} full pages for fee/deadline evidence.`);
  }

  let classified = fresh.map((item) => classify(item, { now }));
  if (catalog.length) {
    for (const item of classified) {
      const program = findProgram(item.title, catalog);
      if (program) item.catalogId = program.id;
    }
  }

  if (useLlm) {
    // With a profile, spend the model budget on items that could still fit you.
    const plausible = (item) => !profile || matchItem({ ...item, status: 'accepted' }, profile, { now }).verdict !== 'ineligible';
    const pool = classified
      .filter((item) => (item.status === 'accepted' || item.status === 'review') && !item.catalogId && plausible(item))
      .slice(0, config.llmLimit);
    if (pool.length) {
      const verdicts = await reviewWithLlm(
        pool,
        {
          bin: config.llmBin,
          model: config.llmModel,
          timeoutMs: config.llmTimeoutMs,
          limit: config.llmLimit,
        },
        { log, warn: logWarn },
      );
      if (verdicts.size) {
        classified = classified.map((item) =>
          verdicts.has(item.id) ? mergeVerdict(item, verdicts.get(item.id)) : item,
        );
        log(`AI review returned ${verdicts.size} verdicts.`);
      }
    }
  }

  let acceptedToday = classified.filter((item) => item.status === 'accepted');

  if (recentTitles.length) {
    const before = acceptedToday.length;
    acceptedToday = acceptedToday.filter(
      (item) => !recentTitles.some((entry) => similarTitles(entry.title, item.title)),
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
  updateStore(storeCopy, acceptedToday, now);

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
  let digest;
  let decisions = null;
  if (profile) {
    decisions = loadDecisions();
    const synced = await syncCloudDecisions(decisions, { logger: { warn: logWarn } });
    if (synced.pulled) log(`Pulled ${synced.pulled} decision(s) you made from the email.`);
    const verified = await verifyCandidates(storeCopy, profile, config, { now, useLlm });
    if (verified.checked) {
      log(`Re-read ${verified.checked} candidate page(s) against your profile; ${verified.dropped} dropped (fee or not fully funded on the full page).`);
    }
    let catalogState = {};
    let catalogChanges = [];
    let catalogChecked = 0;
    if (!options.noCatalog && catalog.length) {
      const checked = await checkCatalogPages(catalog, {
        fetchPageText,
        now,
        maxAgeDays: config.catalogCheckDays,
        force: options.refreshCatalog,
        save: !options.dryRun,
        logger: { log: (...args) => log(...args) },
      });
      catalogState = checked.state;
      catalogChanges = checked.changes;
      catalogChecked = checked.checked;
    } else if (catalog.length) {
      const { loadCatalogState } = await import('./catalog.js');
      catalogState = loadCatalogState();
    }
    const evaluated = evaluateCatalog(catalog, profile, { now, state: catalogState });
    digest = preparePersonalDigest({
      now,
      profile,
      accepted: Object.values(storeCopy.items),
      newIds: new Set(acceptedToday.map((item) => item.id)),
      catalog: evaluated,
      decisions,
      changes: catalogChanges.map(
        (change) =>
          `${change.name}: official page now says ${change.to ?? 'something new'}${change.deadline ? ` · deadline ${change.deadline}` : ''}`,
      ),
      stats: { ...stats, catalogChecked },
    });
    log(
      `For you: ${digest.counts.dueSoon} due soon · ${digest.counts.new} new · ${digest.counts.list} on your list · ${digest.counts.upcoming} coming up · ${digest.counts.hidden} hidden by you · ${Object.values(digest.counts.dropped).reduce((a, b) => a + b, 0)} fully funded filtered out.`,
    );
  } else {
    digest = prepareDigest({
      now,
      accepted: Object.values(storeCopy.items),
      newIds: new Set(acceptedToday.map((item) => item.id)),
      filters: audienceFilters,
      stats,
    });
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
    return;
  }

  const personal = digest.mode === 'personal';
  const subject = personal ? personalSubject(digest) : subjectFor(digest);
  const text = personal ? personalText(digest) : renderText(digest);
  const html = personal ? personalHtml(digest) : renderHtml(digest);
  const files = writeDigestFiles(digest.day, text, html, { preview: options.dryRun });
  log(`Digest written to ${files.html}`);

  if (options.dryRun) {
    console.log(`\n${text}\n`);
    log('Dry run: no email sent, no state saved.');
    return;
  }

  if (mailStatus.configured) {
    const result = await sendDigest({ subject, html, text }, config.mail);
    emailStatus.at = new Date().toISOString();
    if (!result.sent) {
      emailStatus.error = result.reason;
      writeRunStatus();
      logWarn(`Email failed: ${result.reason}`);
      logWarn('State was not advanced, so tomorrow will retry these opportunities.');
      process.exitCode = 1;
      return;
    }
    emailStatus.sent = true;
    emailStatus.transport = result.transport;
    recordDigestSent({ sentAt: emailStatus.at, day: digest.day, how: 'email' });
    log(`Email sent to ${config.mail.to} via ${result.transport}.`);
  } else {
    emailStatus.error = mailStatus.reason;
    recordDigestSent({ day: digest.day, how: 'local' });
    logWarn(`No email configured (${mailStatus.reason}). Local mode: digest written only.`);
    console.log(`\n${text}\n`);
  }

  if (options.noSave) {
    writeRunStatus();
    log('--no-save: state not updated.');
    return;
  }

  if (!mailStatus.configured && !config.saveWithoutEmail) {
    writeRunStatus();
    log('No email configured: state not advanced, so the backlog is not lost. Run `npm run setup`.');
    return;
  }

  writeRunStatus();
  if (decisions) {
    markShown(decisions, digest.shownKeys ?? [], now);
    saveDecisions(decisions);
  }
  markSeen(seen, acceptedToday, now);
  pruneSeen(seen, now);
  saveSeen(seen);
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
  const results = await mapLimit(selected, 4, fetchSource);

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
      case 'setup':
        await runSetup();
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

main().catch((error) => {
  console.error(`[watcher] Error: ${error.message}`);
  if (process.env.DEBUG) console.error(error.stack);
  process.exitCode = 1;
});
