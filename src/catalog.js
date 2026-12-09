/**
 * Renowned programs: a curated catalog (config/programs.json) checked against
 * the profile, plus a light watcher on each official page.
 *
 * Aggregators rarely carry YYGS, RSI or PROMYS, and when they do the no-fee
 * rule drops them. The catalog fixes both: it knows each program's rules,
 * cost and aid, and its usual cycle, and the page check confirms the current
 * deadline and whether applications are open.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from './config.js';
import { parseDateIn } from './analyze.js';
import { checkGeo, normalizePlaces, placeName } from './geo.js';
import { checkAge, checkCatalogCost, checkFormat, costLine } from './match.js';
import { classOffset, describeOffset, interestMatches, profileCodes } from './profile.js';
import { collapseWhitespace, daysUntil, dateKey, fingerprint, mapLimit } from './util.js';

export const CATALOG_FILE = join(paths.root, 'config', 'programs.json');
export const CATALOG_STATE_FILE = join(paths.data, 'catalog-state.json');

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function places(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && /^(any|all)$/i.test(value.trim())) return ['ANY'];
  if (typeof value === 'string' && /^(unclear|unknown|n\/a)$/i.test(value.trim())) return null;
  const list = Array.isArray(value) ? value : String(value).split(/[,/;]|\bor\b|\band\b/i);
  const normalized = normalizePlaces(list);
  return normalized?.length ? normalized : null;
}

function offsetRange(value) {
  if (!Array.isArray(value) || !value.length) return null;
  const numbers = value.map(Number).filter(Number.isInteger);
  if (!numbers.length) return null;
  return [Math.min(...numbers), Math.max(...numbers)];
}

export function normalizeEntry(raw) {
  const eligibility = raw.eligibility ?? {};
  return {
    ...raw,
    tier: Number.isInteger(raw.tier) ? raw.tier : 3,
    confidence: Number.isFinite(raw.confidence) ? raw.confidence : 0.5,
    aliases: Array.isArray(raw.aliases) ? raw.aliases : [],
    eligibility: {
      ...eligibility,
      minAge: Number.isInteger(eligibility.minAge) ? eligibility.minAge : null,
      maxAge: Number.isInteger(eligibility.maxAge) ? eligibility.maxAge : null,
      classOfOffset: offsetRange(eligibility.classOfOffset),
      citizenship: places(eligibility.citizenship),
      residence: places(eligibility.residence),
    },
    cost: raw.cost ?? {},
    cycle: raw.cycle ?? {},
  };
}

export function loadCatalog(file = CATALOG_FILE) {
  if (!existsSync(file)) return [];
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  return (parsed.programs ?? parsed).map(normalizeEntry);
}

export function loadCatalogState(file = CATALOG_STATE_FILE) {
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8')).programs ?? {};
  } catch {
    return {};
  }
}

export function saveCatalogState(programs, file = CATALOG_STATE_FILE) {
  mkdirSync(paths.data, { recursive: true });
  const temp = `${file}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), programs }, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, file);
}

/* ------------------------------------------------------------------------ */
/* Cycle maths                                                              */
/* ------------------------------------------------------------------------ */

function isoDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value ?? '')) ? value : null;
}

/** First date in "11 July – 21 August 2027", forced into `year` when it has none. */
export function programStartFor(entry, year, now = new Date()) {
  const text = String(entry.cycle?.programDates ?? '');
  // The start is the *first* month mentioned ("Starts August 2027; closes 31 Mar" → August).
  let month = -1;
  let position = Infinity;
  MONTH_NAMES.forEach((name, index) => {
    const found = text.search(new RegExp(`\\b${name.slice(0, 3)}`, 'i'));
    if (found >= 0 && found < position) {
      position = found;
      month = index;
    }
  });
  if (month < 0) return `${year}-07-01`;
  const around = text.slice(Math.max(0, position - 6), position + 24);
  const parsed = parseDateIn(around, new Date(year, 0, 1));
  if (parsed && Number(parsed.slice(5, 7)) === month + 1) return `${year}${parsed.slice(4)}`;
  const before = text.slice(Math.max(0, position - 8), position);
  const day = /\blate\s*$/i.test(before) ? 20 : /\bmid[\s-]*$/i.test(before) ? 15 : 1;
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Program year a deadline belongs to: autumn deadlines feed next year's summer. */
function programYearFor(entry, deadline) {
  const explicit = String(entry.cycle?.programDates ?? '').match(/\b(20\d{2})\b/)?.[1];
  const [y, m] = deadline.split('-').map(Number);
  const guess = m >= 9 ? y + 1 : y;
  if (explicit && Math.abs(Number(explicit) - guess) <= 1) return Number(explicit);
  return guess;
}

function shiftYear(iso, years) {
  return `${Number(iso.slice(0, 4)) + years}${iso.slice(4)}`;
}

function monthLabel(iso) {
  const [y, m] = iso.split('-').map(Number);
  return `${MONTH_NAMES[m - 1]} ${y}`;
}

/** Most recent opensMonth-01 on or before `deadline`. */
function openDateBefore(opensMonth, deadline) {
  if (!Number.isInteger(opensMonth)) return null;
  const [y, m] = deadline.split('-').map(Number);
  const year = opensMonth <= m ? y : y - 1;
  return `${year}-${String(opensMonth).padStart(2, '0')}-01`;
}

/**
 * Where the program is in its cycle today.
 * @returns {{status: 'open'|'opening'|'tbd'|'closed', deadline: string|null, confirmed: boolean, year: number, opensOn: string|null, label: string}}
 */
export function cycleStatus(entry, live = null, now = new Date()) {
  const today = dateKey(now);
  const liveDeadline = isoDate(live?.deadline);
  const catalogDeadline = isoDate(entry.cycle?.deadline);
  let deadline = liveDeadline ?? catalogDeadline;
  let confirmed = Boolean(liveDeadline || entry.cycle?.deadlineConfirmed);
  const typical = entry.cycle?.typicalDeadline ? ` (usually ${entry.cycle.typicalDeadline})` : '';

  if (deadline && daysUntil(deadline, now) < 0) {
    // This cycle is over. Estimate the next one a year on.
    const next = shiftYear(deadline, 1);
    return {
      status: 'closed',
      deadline: null,
      estimate: next,
      confirmed: false,
      year: programYearFor(entry, deadline) + 1,
      opensOn: openDateBefore(entry.cycle?.opensMonth, next),
      label: `Closed for this cycle · next deadline around ${monthLabel(next)}`,
    };
  }

  if (deadline) {
    const year = programYearFor(entry, deadline);
    const opensOn = openDateBefore(entry.cycle?.opensMonth, deadline);
    const signal = live?.signal;
    let status = 'open';
    if (signal === 'closed') status = 'closed';
    else if (signal === 'opening' || (signal !== 'open' && opensOn && opensOn > today)) status = 'opening';
    return {
      status,
      deadline,
      confirmed,
      year,
      opensOn: status === 'opening' ? opensOn : null,
      label:
        status === 'opening'
          ? `Opens ${opensOn ? monthLabel(opensOn) : 'soon'}`
          : status === 'closed'
            ? 'Applications closed'
            : confirmed
              ? 'Applications open'
              : 'Deadline from last cycle — confirm',
    };
  }

  // No deadline known: work from the usual opening month and program dates.
  const thisYear = now.getFullYear();
  const startThisYear = programStartFor(entry, thisYear, now);
  const year = today < startThisYear ? thisYear : thisYear + 1;
  let opensOn = null;
  if (Number.isInteger(entry.cycle?.opensMonth)) {
    const month = entry.cycle.opensMonth;
    const candidate = `${month >= 8 ? year - 1 : year}-${String(month).padStart(2, '0')}-01`;
    opensOn = candidate;
  }
  if (live?.signal === 'open') {
    return { status: 'open', deadline: null, confirmed: false, year, opensOn: null, label: `Applications open · deadline not published${typical}` };
  }
  if (live?.signal === 'closed') {
    return { status: 'closed', deadline: null, confirmed: false, year: year + 1, opensOn, label: 'Applications closed' };
  }
  if (opensOn && opensOn > today) {
    return { status: 'opening', deadline: null, confirmed: false, year, opensOn, label: `Usually opens ${monthLabel(opensOn)}${typical}` };
  }
  return { status: 'tbd', deadline: null, confirmed: false, year, opensOn, label: `Deadline not published yet${typical}` };
}

/* ------------------------------------------------------------------------ */
/* Eligibility                                                              */
/* ------------------------------------------------------------------------ */

function checkClass(profile, entry, year) {
  const range = entry.eligibility.classOfOffset;
  if (!range) {
    return entry.eligibility.gradeRule
      ? { result: 'unknown', text: entry.eligibility.gradeRule }
      : { result: 'unknown', text: 'School year rule not stated' };
  }
  const offset = classOffset(profile, year);
  if (offset === null) return { result: 'unknown', text: entry.eligibility.gradeRule ?? 'Needs your graduation year' };
  const [min, max] = range;
  const plural = (value) => `${describeOffset(value)}s`;
  const want =
    min === max ? plural(min) : max - min === 1 ? `${plural(max)} and ${plural(min).replace(/^rising /, '')}` : `${plural(max)} to ${plural(min)}`;
  if (offset >= min && offset <= max) return { result: 'pass', text: `Rising ${describeOffset(offset).replace(/^rising /, '')} in ${year} (takes ${want})` };
  return {
    result: 'fail',
    text: `You're a ${describeOffset(offset)} in ${year}; takes ${want}`,
    tooYoung: offset > max,
  };
}

function checkPlaces(profile, entry) {
  const { citizenship, residence } = entry.eligibility;
  if (!citizenship && !residence) return { result: 'unknown', text: 'Nationality rules unclear' };
  const citizenRule = citizenship && !citizenship.includes('ANY') ? citizenship : null;
  const residenceRule = residence && !residence.includes('ANY') ? residence : null;
  // A program needs both: right citizenship (if listed) and right residence (if listed).
  if (citizenRule) {
    const check = checkGeo({ restricted: true, allowed: citizenRule, except: [] }, profile.citizenship);
    if (check.result === 'fail') return { result: 'fail', text: `${check.text} (citizenship)` };
  }
  if (residenceRule) {
    const check = checkGeo({ restricted: true, allowed: residenceRule, except: [] }, [profile.residence]);
    if (check.result === 'fail') return { result: 'fail', text: `${check.text} (residence)` };
    return { result: 'pass', text: `Open to residents of ${placeName(profile.residence)}` };
  }
  if (citizenRule) return { result: 'pass', text: `Open to ${placeName(profile.citizenship[0])} citizens` };
  return { result: 'pass', text: 'Open to international students' };
}

const GENDER_TEXT = {
  'girls-nonbinary': 'girls and nonbinary students',
  girls: 'girls',
  boys: 'boys',
};

function checkGender(profile, entry) {
  const rule = entry.eligibility.gender;
  if (!rule || rule === 'any') return null;
  const allowed = { 'girls-nonbinary': ['female', 'nonbinary'], girls: ['female'], boys: ['male'] }[rule] ?? [];
  const label = GENDER_TEXT[rule] ?? rule;
  if (!profile.gender) return { result: 'unknown', text: `Only for ${label} (set "gender" in your profile to filter)` };
  return allowed.includes(profile.gender)
    ? { result: 'pass', text: `Open to ${label}` }
    : { result: 'fail', text: `Only for ${label}` };
}

function evaluateYear(entry, profile, year, now) {
  const start = programStartFor(entry, year, now);
  const age = checkAge(
    profile,
    { minAge: entry.eligibility.minAge, maxAge: entry.eligibility.maxAge },
    { start, now, levels: ['high-school'] },
  );
  const checks = {
    age,
    school: checkClass(profile, entry, year),
    country: checkPlaces(profile, entry),
    format: checkFormat(profile, entry.format === 'unknown' ? null : entry.format),
    funding: checkCatalogCost(profile, entry),
  };
  const gender = checkGender(profile, entry);
  if (gender) checks.gender = gender;
  return { year, start, checks };
}

function tooYoungOnly(checks) {
  const fails = Object.entries(checks).filter(([, check]) => check.result === 'fail');
  return (
    fails.length > 0 &&
    fails.every(([key, check]) => (key === 'school' || key === 'age') && check.tooYoung)
  );
}

const TIER_SCORE = { 1: 70, 2: 50, 3: 30, 0: 0 };

/**
 * Evaluate one catalog program for one person.
 */
export function evaluateProgram(entry, profile, { now = new Date(), live = null } = {}) {
  if ((profile.skip ?? []).includes(entry.id)) return { entry, verdict: 'skip', blockers: [], checks: {} };
  if (entry.status === 'discontinued' || entry.status === 'paused') {
    return { entry, verdict: 'inactive', blockers: [{ key: 'inactive', text: `Program ${entry.status}` }], checks: {} };
  }

  const cycle = cycleStatus(entry, live, now);
  let attempt = evaluateYear(entry, profile, cycle.year, now);
  let laterYear = null;
  if (tooYoungOnly(attempt.checks)) {
    for (const year of [cycle.year + 1, cycle.year + 2]) {
      const next = evaluateYear(entry, profile, year, now);
      if (!Object.values(next.checks).some((check) => check.result === 'fail')) {
        laterYear = year;
        attempt = next;
        break;
      }
    }
  }

  const fails = Object.entries(attempt.checks).filter(([, check]) => check.result === 'fail');
  let verdict;
  if (fails.length) verdict = 'ineligible';
  else if (laterYear) verdict = 'later';
  else if (entry.confidence < 0.5 || entry.status === 'unknown') verdict = 'unclear';
  else if (Object.values(attempt.checks).some((check) => check.result === 'unknown')) {
    // Age or school year confirmed + money OK is enough to list it; anything else is a "check".
    const core = attempt.checks.age.result === 'pass' || attempt.checks.school.result === 'pass';
    verdict =
      core &&
      attempt.checks.funding.result !== 'unknown' &&
      attempt.checks.country.result !== 'unknown' &&
      attempt.checks.gender?.result !== 'unknown'
        ? 'eligible'
        : 'unclear';
  } else verdict = 'eligible';

  const text = [entry.name, entry.host, ...(entry.fields ?? [])].join(' ');
  const interests = interestMatches(profile, text);
  let score = (TIER_SCORE[entry.tier] ?? 20) + Math.min(3, interests.length) * 6;
  if (['free', 'fully-funded'].includes(entry.cost?.model)) score += 8;
  if (cycle.deadline && daysUntil(cycle.deadline, now) <= 45) score += 5;
  if (entry.confidence < 0.6) score -= 15;

  return {
    entry,
    verdict,
    year: laterYear ?? cycle.year,
    laterYear,
    start: attempt.start,
    checks: attempt.checks,
    blockers: fails.map(([key, check]) => ({ key, text: check.text })),
    cycle: laterYear ? { ...cycleStatus(entry, null, now), label: `Eligible from ${laterYear}` } : cycle,
    cost: costLine(entry.cost) || 'Cost not published',
    interests,
    score,
    live,
  };
}

export function evaluateCatalog(programs, profile, { now = new Date(), state = {} } = {}) {
  return programs
    .map((entry) => evaluateProgram(entry, profile, { now, live: state[entry.id] ?? null }))
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
}

/* ------------------------------------------------------------------------ */
/* Linking aggregator posts to catalog programs                             */
/* ------------------------------------------------------------------------ */

/** Find the catalog program an aggregator headline is about, if any. */
export function findProgram(title, programs) {
  const fp = ` ${fingerprint(title)} `;
  const raw = String(title ?? '');
  for (const entry of programs) {
    for (const name of [entry.name, ...(entry.aliases ?? [])]) {
      if (!name) continue;
      if (/^[A-Z0-9]{3,6}$/.test(name)) {
        if (new RegExp(`\\b${name}\\b`).test(raw)) return entry;
        continue;
      }
      const needle = fingerprint(name);
      if (needle.length >= 8 && fp.includes(` ${needle} `)) return entry;
    }
  }
  return null;
}

/* ------------------------------------------------------------------------ */
/* Official page check                                                      */
/* ------------------------------------------------------------------------ */

const OPEN_RE =
  /\b(?:applications?|the\s+application|registration)\s+(?:for\s+[^.]{0,40}?\s+)?(?:is|are|has|have)?\s*(?:now\s+)?(?:officially\s+)?(?:open|live|being\s+accepted)\b|\bapply\s+now\b|\bnow\s+accepting\s+applications\b/i;
const CLOSED_RE =
  /\b(?:applications?|the\s+application|registration)\s+(?:for\s+[^.]{0,40}?\s+)?(?:is|are|has|have)\s+(?:now\s+)?(?:closed|ended)\b|\bno\s+longer\s+accepting\s+applications\b|\bapplication\s+(?:period|window)\s+(?:is|has)\s+(?:now\s+)?closed\b/i;
const OPENING_RE =
  /\b(?:applications?|the\s+application|registration)\s+(?:for\s+[^.]{0,40}?\s+)?(?:will\s+)?(?:open|opens|re-?open|launch(?:es)?)\s+(?:on|in|at\s+the\s+(?:start|beginning)\s+of|by|this)\s+([^.;]{3,40})/i;

const DEADLINE_WORDS =
  /(deadline|apply\s+by|applications?\s+(?:close|closes|due|must\s+be\s+(?:received|submitted))|due\s+(?:date|by)|closing\s+date|submit(?:ted)?\s+by|no\s+later\s+than|regular\s+decision|early\s+(?:decision|action))/gi;

/** Deadlines that are not the application deadline: offers, payments, decisions. */
const NOT_APPLICATION =
  /\b(?:accept|decline|commit|confirm(?:ation)?|enrol(?:l)?(?:ment)?|deposit|pay(?:ment)?|tuition|withdraw(?:al)?|refund|notified|notification|decision\s+release|decisions?\s+(?:are\s+)?(?:released|sent)|financial\s+aid\s+by|results?|housing|visa|travel|arrival|check[\s-]?in|move[\s-]?in|registration\s+for\s+classes)\b/i;

/**
 * Future application deadlines on a page, best first: dates labelled as an
 * application deadline beat a bare "deadline", and offer/payment/decision
 * dates are ignored ("Deadline to accept offer / pay tuition: Dec 16").
 */
export function futureDeadlines(text, now = new Date()) {
  const clean = collapseWhitespace(text);
  const strong = new Set();
  const weak = new Set();
  DEADLINE_WORDS.lastIndex = 0;
  let match;
  let guard = 0;
  while ((match = DEADLINE_WORDS.exec(clean)) !== null && guard < 40) {
    guard += 1;
    const after = clean.slice(match.index, match.index + 110);
    const before = clean.slice(Math.max(0, match.index - 45), match.index);
    // Only the words between the keyword and its date describe what the date is for.
    const dateAt = after.search(/\b(?:20\d{2}-\d{2}-\d{2}|\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]{3,9}|[A-Za-z]{3,9}\s+\d{1,2}(?:st|nd|rd|th)?),?\s*20\d{2}/);
    const label = dateAt > 0 ? after.slice(0, dateAt) : after.slice(0, 60);
    if (NOT_APPLICATION.test(label) || NOT_APPLICATION.test(before.split(/[.;:]/).pop() ?? '')) continue;
    // Only explicit-year dates: a yearless date on an official page is usually last year's.
    const date = /\b20\d{2}\b/.test(after) ? parseDateIn(after, now) : null;
    if (!date) continue;
    const days = daysUntil(date, now);
    if (days === null || days < 0 || days > 420) continue;
    const isApplication = /\bapplication|\bapply|\bregular\s+decision|\bearly\s+(?:decision|action)|\bsubmi/i.test(`${before.slice(-30)} ${label}`);
    (isApplication ? strong : weak).add(date);
  }
  const pick = strong.size ? strong : weak;
  return [...pick].sort();
}

/** Signals on one official page. */
export function readOfficialPage(text, now = new Date()) {
  const clean = collapseWhitespace(text);
  const deadlines = futureDeadlines(clean, now);
  let signal = null;
  let snippet = null;
  const closed = CLOSED_RE.exec(clean);
  const open = OPEN_RE.exec(clean);
  const opening = OPENING_RE.exec(clean);
  // "Applications for 2027 are now open" beats a stale "2026 applications closed" further down.
  const first = [open && { kind: 'open', m: open }, closed && { kind: 'closed', m: closed }, opening && { kind: 'opening', m: opening }]
    .filter(Boolean)
    .sort((a, b) => a.m.index - b.m.index)[0];
  if (first) {
    signal = first.kind;
    snippet = clean.slice(Math.max(0, first.m.index - 30), first.m.index + first.m[0].length + 40).trim();
  }
  if (deadlines.length && signal === 'closed') signal = null; // a future deadline overrides boilerplate
  return { signal, deadline: deadlines[0] ?? null, deadlines, snippet };
}

/**
 * Refresh the official-page state for catalog programs. Pages are checked at
 * most every `maxAgeDays`; failures keep the previous reading.
 */
export async function checkCatalogPages(programs, { fetchPageText, now = new Date(), maxAgeDays = 3, force = false, save = true, logger = console } = {}) {
  const state = loadCatalogState();
  const due = programs.filter((entry) => {
    if (entry.status === 'discontinued' || (entry.tier ?? 0) < 1) return false;
    const previous = state[entry.id];
    if (force || !previous?.checkedAt) return true;
    return (now.getTime() - Date.parse(previous.checkedAt)) / 86_400_000 >= maxAgeDays;
  });
  let ok = 0;
  let failed = 0;
  const changes = [];

  await mapLimit(due, 4, async (entry) => {
    const previous = state[entry.id] ?? {};
    const urls = [...new Set([entry.applyUrl, entry.url].filter((url) => /^https?:\/\//.test(url ?? '')))];
    const readings = [];
    let lastError = null;
    for (const url of urls) {
      try {
        const text = await fetchPageText(url);
        if (text) readings.push({ url, ...readOfficialPage(text, now) });
      } catch (error) {
        lastError = error.message;
      }
    }
    if (!readings.length) {
      failed += 1;
      state[entry.id] = { ...previous, checkedAt: now.toISOString(), ok: false, error: lastError ?? 'empty page' };
      return;
    }
    ok += 1;
    const deadline = readings.map((reading) => reading.deadline).filter(Boolean).sort()[0] ?? null;
    const signal = readings.find((reading) => reading.signal)?.signal ?? null;
    const snippet = readings.find((reading) => reading.snippet)?.snippet ?? null;
    const changed =
      Boolean(previous.checkedAt) &&
      ((signal && signal !== previous.signal) || (deadline && deadline !== previous.deadline));
    if (changed) changes.push({ id: entry.id, name: entry.name, from: previous.signal, to: signal, deadline });
    state[entry.id] = {
      checkedAt: now.toISOString(),
      ok: true,
      error: null,
      signal,
      deadline,
      snippet: snippet?.slice(0, 200) ?? null,
      changedAt: changed ? now.toISOString() : previous.changedAt ?? null,
      previous: changed ? { signal: previous.signal ?? null, deadline: previous.deadline ?? null } : previous.previous ?? null,
    };
  });

  if (save) saveCatalogState(state);
  if (due.length) logger.log?.(`[catalog] Checked ${due.length} official page(s): ${ok} read, ${failed} failed, ${changes.length} changed.`);
  return { state, checked: due.length, ok, failed, changes };
}
