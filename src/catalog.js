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
import { futureDeadlines, printsDate, readOfficialPage, saysExtended } from './page-reader.js';
import { daysUntil, dateKey, fingerprint, mapLimit, sha1 } from './util.js';

export { futureDeadlines, readOfficialPage };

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

/** {from, to, year}: born between two dates, for the edition of `year`. Either end may be open. */
function bornWindow(value) {
  if (!value || !Number.isInteger(value.year)) return null;
  const from = isoDate(value.from);
  const to = isoDate(value.to);
  return from || to ? { from, to, year: value.year } : null;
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
      born: bornWindow(eligibility.born),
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

/** The first month named in a text, as {month: 0-11, position}. */
function firstMonth(text) {
  let month = -1;
  let position = Infinity;
  MONTH_NAMES.forEach((name, index) => {
    const found = text.search(new RegExp(`\\b${name.slice(0, 3)}`, 'i'));
    if (found >= 0 && found < position) {
      position = found;
      month = index;
    }
  });
  return { month, position };
}

/** Program dates without the asides: "(Early Action deadline was 2026-10-15)" is not when it starts. */
function datesText(entry) {
  return String(entry.cycle?.programDates ?? '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(?:deadline|apply by|applications? (?:close|due))[^.;\d]{0,30}20\d{2}-\d{2}-\d{2}/gi, ' ');
}

/** First date in "11 July – 21 August 2027", forced into `year` when it has none. */
export function programStartFor(entry, year, now = new Date()) {
  const text = datesText(entry);
  // The start is the *first* month mentioned ("Starts August 2027; closes 31 Mar" → August).
  const { month, position } = firstMonth(text);
  // "2026: 28 June - 2 Aug; 2027: 27 June - 1 Aug": read the part about the latest year.
  const iso = /\b20\d{2}-(\d{2})-(\d{2})\b/.exec(text);
  if (iso && iso.index < position) return `${year}-${iso[1]}-${iso[2]}`;
  if (month < 0) return `${year}-07-01`;
  // "10 to 20 August": the start is the 10th, not the day next to the month.
  const range = /\b(\d{1,2})(?:st|nd|rd|th)?\s*(?:-|–|—|to|until|do)\s*\d{1,2}(?:st|nd|rd|th)?\s*(?:of\s+)?$/i.exec(text.slice(0, position));
  if (range && Number(range[1]) >= 1 && Number(range[1]) <= 31) return `${year}-${String(month + 1).padStart(2, '0')}-${range[1].padStart(2, '0')}`;
  const around = text.slice(Math.max(0, position - 6), position + 24);
  const parsed = parseDateIn(around, new Date(year, 0, 1));
  if (parsed && Number(parsed.slice(5, 7)) === month + 1) return `${year}${parsed.slice(4)}`;
  const before = text.slice(Math.max(0, position - 8), position);
  const day = /\blate\s*$/i.test(before) ? 20 : /\bmid[\s-]*$/i.test(before) ? 15 : 1;
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Program year a deadline belongs to: the first edition that starts after it. */
function programYearFor(entry, deadline) {
  const stated = [...String(entry.cycle?.programDates ?? '').matchAll(/\b(20\d{2})\b/g)].map((match) => Number(match[1]));
  const [y, m] = deadline.split('-').map(Number);
  // Without a month to go by, take autumn deadlines as feeding next summer.
  const dated = firstMonth(datesText(entry)).month >= 0;
  const guess = dated ? (programStartFor(entry, y) >= deadline ? y : y + 1) : m >= 9 ? y + 1 : y;
  // Program dates that name the year win, unless they only describe an older edition.
  if (!stated.length || stated.includes(guess)) return guess;
  return stated.find((year) => year >= y && Math.abs(year - guess) <= 1) ?? guess;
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

function monthStart(year, month) {
  return `${year}-${String(month).padStart(2, '0')}-01`;
}

/** Last day of a month: "usually closes in March" means the end of March at the latest. */
function monthEnd(year, month) {
  return dateKey(new Date(year, month, 0));
}

/** First date with this month (1-12) that is not before `from`. */
function nextMonthFrom(month, from, end = false) {
  const year = Number(from.slice(0, 4));
  for (const candidate of [year - 1, year, year + 1, year + 2]) {
    const date = end ? monthEnd(candidate, month) : monthStart(candidate, month);
    if (date >= from) return date;
  }
  return null;
}

/** Some pages carry another program's dates, or last year's, until the new round is near: `cycle.readFrom` says from when to believe them. */
function pageCounts(entry, today) {
  const from = isoDate(entry.cycle?.readFrom);
  return !from || from <= today;
}

/**
 * Where the program is in its cycle today.
 *
 * What the official page says today beats the catalog; the catalog's stated
 * dates beat estimates from past cycles. `next` is the date to sort by: the
 * deadline while it is open, otherwise the (expected) opening day.
 *
 * @returns {{status: 'open'|'opening'|'tbd'|'closed', deadline: string|null, estimate?: string|null, confirmed: boolean, year: number, opensOn: string|null, opensApprox: boolean, openedOn: string|null, label: string, next: {date: string, kind: 'deadline'|'opens', approx: boolean}|null}}
 */
export function cycleStatus(entry, live = null, now = new Date()) {
  if (live && !pageCounts(entry, dateKey(now))) live = null;
  const result = baseCycle(entry, live, now);
  const today = dateKey(now);
  const deadline = result.deadline ?? null;
  const opens = result.status !== 'open' ? result.opensOn : null;
  // "Around December" still holds on 27 December; a month that is over is not something to wait for.
  const ahead = opens && (opens >= today || (result.opensApprox !== false && opens.slice(0, 7) === today.slice(0, 7)));
  let next = null;
  if (result.status === 'open' && deadline) next = { date: deadline, kind: 'deadline', approx: !result.confirmed };
  else if (ahead) next = { date: opens, kind: 'opens', approx: result.opensApprox !== false };
  else if (deadline) next = { date: deadline, kind: 'deadline', approx: !result.confirmed };
  else if (result.estimate) next = { date: result.estimate, kind: 'deadline', approx: true };
  const cycle = { opensApprox: true, openedOn: null, estimate: null, ...result, next };
  if (!next && opens && opens < today && result.status !== 'closed') {
    const text = result.status === 'opening' ? 'Opens soon' : 'Should be open by now, check the page';
    Object.assign(cycle, { badge: text, label: text, checkNow: true });
  }
  return cycle;
}

/** A page that stopped loading keeps its old words; after a while they no longer count. */
const STALE_DAYS = 10;

function stillReadable(live, now) {
  if (live?.ok !== false) return true;
  return Boolean(live.lastReadAt) && now.getTime() - Date.parse(live.lastReadAt) <= STALE_DAYS * DAY_MS;
}

function baseCycle(entry, live, now) {
  const today = dateKey(now);
  const cycle = entry.cycle ?? {};
  const liveDeadline = isoDate(live?.deadline);
  const catalogDeadline = isoDate(cycle.deadline);
  let deadline = liveDeadline ?? catalogDeadline;
  // A deadline the page showed and has since passed still ends that cycle.
  const last = isoDate(live?.lastDeadline);
  if (last && last < today && (!deadline || (deadline < today && last > deadline))) deadline = last;
  const approxLive = Boolean(liveDeadline && live.deadlineApprox);
  const confirmed = Boolean((liveDeadline && !approxLive) || (!liveDeadline && cycle.deadlineConfirmed));
  const typical = cycle.typicalDeadline ? ` (usually ${cycle.typicalDeadline})` : '';
  let signal = live?.signal === 'weak-open' ? null : live?.signal ?? null;
  if (signal === 'open' && !stillReadable(live, now)) signal = null;

  // An opening date stated for the coming cycle, by the page or in the catalog.
  const liveOpens = isoDate(live?.opensOn);
  const statedOpens = liveOpens ?? isoDate(cycle.opensOn);
  const statedApprox = liveOpens ? Boolean(live.opensApprox) : !cycle.opensConfirmed;
  // Nothing opens after it closes: such a date belongs to another cycle.
  const upcomingOpen = statedOpens && statedOpens > today && !(deadline && deadline >= today && statedOpens > deadline) ? statedOpens : null;
  const openedOn = statedOpens && statedOpens <= today && !statedApprox ? statedOpens : isoDate(live?.openedAt?.slice?.(0, 10));
  // A confirmed opening day that has arrived means open, until it is old enough to be last year's.
  const openedByDate = !signal && statedOpens && !statedApprox && statedOpens <= today && daysUntil(statedOpens, now) >= -150;

  if (deadline && daysUntil(deadline, now) < 0) {
    // This cycle is over. Estimate the next one a year on.
    let next = shiftYear(deadline, 1);
    while (next < today) next = shiftYear(next, 1);
    const opensOn = upcomingOpen ?? openDateBefore(cycle.opensMonth, next);
    // Many pages keep saying "applications are open" for weeks after the deadline.
    // Believe "open" when it turned open after that deadline, or the next window's usual month is here.
    const turned = live?.openedAt && dateKey(new Date(live.openedAt)) > deadline;
    const due = openDateBefore(cycle.opensMonth, next);
    const reopened = (signal === 'open' && stillReadable(live, now) && (turned || (due && due <= today))) || Boolean(openedByDate && statedOpens > deadline);
    const soon = !reopened && signal === 'opening' && opensOn && opensOn <= today;
    return {
      status: reopened ? 'open' : soon ? 'opening' : 'closed',
      deadline: null,
      // Open now with a "deadline" most of a year away is last year's date, not a deadline.
      estimate: reopened && daysUntil(next, now) > 200 ? null : next,
      confirmed: false,
      year: programYearFor(entry, deadline) + 1,
      opensOn: reopened ? null : opensOn,
      opensApprox: upcomingOpen ? statedApprox : true,
      openedOn: reopened ? openedOn : null,
      label: reopened
        ? 'Applications open again · deadline not published'
        : soon
          ? 'Opens soon'
          : opensOn && opensOn > today
            ? `Closed · reopens around ${monthLabel(opensOn)}`
            : `Closed for this cycle · next deadline around ${monthLabel(next)}`,
    };
  }

  if (deadline) {
    const year = programYearFor(entry, deadline);
    const estimated = openDateBefore(cycle.opensMonth, deadline);
    const opensOn = upcomingOpen ?? estimated;
    let status = 'open';
    if (signal === 'closed') status = 'closed';
    else if (signal === 'opening' && (upcomingOpen || !openedOn)) status = 'opening';
    else if (signal !== 'open' && (upcomingOpen || (estimated && estimated > today && !openedOn))) status = 'opening';
    const shown = status === 'opening' ? opensOn : null;
    return {
      status,
      deadline,
      confirmed,
      year,
      opensOn: shown,
      opensApprox: upcomingOpen ? statedApprox : true,
      openedOn: status === 'open' ? openedOn : null,
      label:
        status === 'opening'
          ? shown && shown > today
            ? `Opens ${upcomingOpen && !statedApprox ? shortDay(shown) : `around ${monthLabel(shown)}`}`
            : 'Opens soon'
          : status === 'closed'
            ? 'Applications closed'
            : confirmed
              ? 'Applications open'
              : approxLive
                ? 'Deadline could be read two ways, check the page'
                : 'Deadline from last cycle, confirm',
    };
  }

  // No deadline known: work from the usual months and the program dates.
  const thisYear = now.getFullYear();
  const startThisYear = programStartFor(entry, thisYear, now);
  const year = today < startThisYear ? thisYear : thisYear + 1;
  const deadlineMonth = Number.isInteger(cycle.deadlineMonth) && cycle.deadlineMonth >= 1 ? cycle.deadlineMonth : null;
  const estimate = deadlineMonth ? nextMonthFrom(deadlineMonth, today, true) : null;
  let programYear = estimate ? Math.max(year, programYearFor(entry, estimate)) : year;
  let opensOn = upcomingOpen;
  let opensApprox = upcomingOpen ? statedApprox : true;
  if (!opensOn && Number.isInteger(cycle.opensMonth) && cycle.opensMonth >= 1) {
    if (estimate) opensOn = openDateBefore(cycle.opensMonth, estimate);
    else opensOn = monthStart(cycle.opensMonth >= 8 ? year - 1 : year, cycle.opensMonth);
    opensApprox = true;
    // Months with no word from the page: that window is gone, watch for the next one.
    if (!estimate && !signal && daysUntil(opensOn, now) < -150) {
      opensOn = shiftYear(opensOn, 1);
      programYear += 1;
    }
  }

  if (signal === 'open' || openedByDate) {
    return { status: 'open', deadline: null, estimate, confirmed: false, year: programYear, opensOn: null, openedOn, label: `Applications open · deadline not published${typical}` };
  }
  if (signal === 'closed') {
    // Closed with this cycle's usual window still ahead of us means "not open yet".
    const ahead = opensOn && opensOn > today;
    const nextOpen = ahead ? opensOn : opensOn ? shiftYear(opensOn, 1) : null;
    return {
      status: 'closed',
      deadline: null,
      estimate: ahead || !estimate ? estimate : shiftYear(estimate, 1),
      confirmed: false,
      year: ahead ? programYear : programYear + (estimate || opensOn ? 1 : 0),
      opensOn: nextOpen,
      opensApprox,
      label: nextOpen ? `Closed · ${opensApprox ? 'usually ' : ''}reopens ${opensApprox ? monthLabel(nextOpen) : shortDay(nextOpen)}` : 'Applications closed',
    };
  }
  if (opensOn && opensOn > today) {
    return {
      status: 'opening',
      deadline: null,
      estimate,
      confirmed: false,
      year: programYear,
      opensOn,
      opensApprox,
      label: `${opensApprox ? `Usually opens ${monthLabel(opensOn)}` : `Opens ${shortDay(opensOn)}`}${typical}`,
    };
  }
  // "Not yet open" after the usual month has started: any day now, for this same cycle.
  if (signal === 'opening') {
    return { status: 'opening', deadline: null, estimate, confirmed: false, year: programYear, opensOn, opensApprox: true, label: 'Opens soon' };
  }
  return { status: 'tbd', deadline: null, estimate, confirmed: false, year: programYear, opensOn, opensApprox: true, label: `Deadline not published yet${typical}` };
}

function shortDay(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTH_NAMES[m - 1].slice(0, 3)} ${y}`;
}

/* ------------------------------------------------------------------------ */
/* Eligibility                                                              */
/* ------------------------------------------------------------------------ */

function checkClass(profile, entry, year) {
  const range = entry.eligibility.classOfOffset;
  if (!range) {
    // "Any high-school student" is a rule you can pass without a number in it.
    const offset = classOffset(profile, year);
    const anySchool = /\b(high|secondary)[- ]?(?:\/high )?school|\bsecondary (?:pupils|students)|\b(?:pupils|students) of (?:the polish school system|(?:upper-)?secondary)|^school pupils|not (?:yet a university student|started an undergraduate)|\bgrades 9(?:-| to )12|pre-?university|pre-?college|\bliceum|szk[oó]ł/i.test(entry.eligibility.gradeRule ?? '');
    if (anySchool && offset !== null && offset >= 0) return { result: 'pass', text: 'Open to high-school students' };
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

/**
 * A birth-date window is exact where an age is not: "must not turn 17 before
 * the last day" or "turns 17 during the year". It moves along a year per edition.
 */
function checkBorn(profile, entry, year) {
  const window = entry.eligibility.born;
  const from = window.from ? shiftYear(window.from, year - window.year) : null;
  const to = window.to ? shiftYear(window.to, year - window.year) : null;
  const rule = from && to ? `born ${shortDay(from)} to ${shortDay(to)}` : from ? `born on or after ${shortDay(from)}` : `born on or before ${shortDay(to)}`;
  const expected = year === window.year ? '' : ', if the rule stays the same';
  if (from && profile.birthDate < from) return { result: 'fail', text: `Too old for the ${year} edition: must be ${rule}${expected}`, tooYoung: false };
  if (to && profile.birthDate > to) return { result: 'fail', text: `Too young for the ${year} edition: must be ${rule}${expected}`, tooYoung: true };
  return { result: 'pass', text: `Your birth date fits (${rule}${expected})` };
}

function evaluateYear(entry, profile, year, now) {
  const start = programStartFor(entry, year, now);
  const age = entry.eligibility.born
    ? checkBorn(profile, entry, year)
    : checkAge(
        profile,
        { minAge: entry.eligibility.minAge, maxAge: entry.eligibility.maxAge },
        { start, now, levels: ['high-school'] },
      );
  const checks = {
    age,
    school: checkClass(profile, entry, year),
    country: checkPlaces(profile, entry),
    format: checkFormat(profile, entry.format === 'unknown' ? null : entry.format, { kind: entry.kind, worthwhile: entry.tier <= 2 || Boolean(entry.reward) }),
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

/** The cycle to watch when you only qualify `years` later: same calendar, moved on. */
function laterCycle(entry, cycle, laterYear) {
  const years = laterYear - cycle.year;
  const close = cycle.deadline ?? cycle.estimate ?? null;
  const opens = cycle.opensOn ?? isoDate(entry.cycle?.opensOn) ?? (close ? openDateBefore(entry.cycle?.opensMonth, close) : null);
  const base = opens ? { date: opens, kind: 'opens' } : close ? { date: close, kind: 'deadline' } : null;
  return {
    ...cycle,
    status: 'closed',
    deadline: null,
    estimate: close ? shiftYear(close, years) : null,
    openedOn: null,
    badge: undefined,
    checkNow: false,
    opensOn: opens ? shiftYear(opens, years) : null,
    opensApprox: true,
    next: base ? { ...base, date: shiftYear(base.date, years), approx: true } : null,
    label: `Eligible from ${laterYear}`,
  };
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
    cycle: laterYear ? laterCycle(entry, cycle, laterYear) : cycle,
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

/** After these acronyms, these words name a different program of the same family. */
const OTHER_PROGRAM = {
  PROMYS: '\\s+(?:Europe|India)\\b',
  UWC: '\\s+(?:ISAK|Atlantic|Adriatic|Dilijan|Mostar|Mahindra|Pearson|Robert Bosch|Red Cross|Changshu|Maastricht|Thailand|East Africa|Costa Rica|USA|Waterford|(?:Summer|Short)\\b)',
};

const NAMES = new WeakMap();
/** The searchable names of a program, worked out once: every post is compared with every program. */
function searchNames(entry) {
  let names = NAMES.get(entry);
  if (!names) {
    names = [entry.name, ...(entry.aliases ?? [])].filter(Boolean).map((name) => {
      const needle = fingerprint(name);
      // Acronyms ("RSI", "SUMaC", "JAX SSP") are whole words in this exact case.
      const acronym = /^[A-Z0-9]{3,6}$/.test(name) || (needle.length < 8 && /[A-Z].*[A-Z]/.test(name));
      if (!acronym) return needle.length >= 8 ? { needle, size: needle.length } : null;
      const literal = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const other = OTHER_PROGRAM[name] ? `(?!${OTHER_PROGRAM[name]})` : '';
      return { short: new RegExp(`(?<![\\p{L}\\p{N}])${literal}(?![\\p{L}\\p{N}])${other}`, 'u'), size: needle.length };
    });
    names = names.filter(Boolean);
    NAMES.set(entry, names);
  }
  return names;
}

/**
 * Find the catalog program an aggregator headline is about, if any. The longest
 * matching name wins, so "PROMYS Europe" is not filed under "PROMYS".
 */
export function findProgram(title, programs) {
  const fp = ` ${fingerprint(title)} `;
  const raw = String(title ?? '');
  let best = null;
  let size = 0;
  for (const entry of programs) {
    for (const name of searchNames(entry)) {
      if (name.size > size && (name.short ? name.short.test(raw) : fp.includes(` ${name.needle} `))) {
        best = entry;
        size = name.size;
      }
    }
  }
  return best;
}

/* ------------------------------------------------------------------------ */
/* Official page check                                                      */
/* ------------------------------------------------------------------------ */

const DAY_MS = 86_400_000;

/**
 * How often a program's page deserves a look: every day when its window is
 * about to open, should be open already, is closing soon, or is one you care
 * about; every few days otherwise; weekly when it is years away.
 */
export function checkIntervalDays(entry, live, now = new Date(), { hot = new Set(), maxAgeDays = 3 } = {}) {
  if (hot.has(entry.id)) return 0.5;
  const cycle = cycleStatus(entry, live, now);
  const opens = cycle.opensOn ? daysUntil(cycle.opensOn, now) : null;
  if (cycle.status !== 'open' && opens !== null && opens <= 45 && opens >= -150) return 0.5;
  if (cycle.deadline && (daysUntil(cycle.deadline, now) ?? 99) <= 21) return 0.5;
  if (cycle.status === 'tbd') return Math.min(2, maxAgeDays);
  if (opens !== null && opens > 200) return Math.max(7, maxAgeDays);
  return maxAgeDays;
}

/** Bump when the page reader changes enough that old readings cannot be compared with new ones. */
const READER_VERSION = 3;

/** Did this reading move the window? Only real transitions count, never the first reading. */
export function pageChange(previous, reading, now = new Date()) {
  if (!previous?.checkedAt) return null;
  const today = dateKey(now);
  const wasOpen = previous.signal === 'open';
  // A blank reading is not a closing: go by the last thing the page clearly said.
  const before = previous.lastSignal ?? previous.signal;
  // Long silence after a deadline, then "open" again, is a new window.
  const silentSinceDeadline = before === 'open' && !previous.signal && previous.lastDeadline;
  if (reading.signal === 'open' && (before === 'closed' || before === 'opening' || silentSinceDeadline)) return 'opened';
  if (reading.deadline && reading.deadline !== previous.deadline && reading.deadline >= today) {
    return previous.deadline && previous.deadline >= today ? 'deadline-moved' : 'deadline-out';
  }
  if (reading.signal === 'opening' && reading.opensOn && reading.opensOn !== previous.opensOn) return 'opening-date-out';
  if (reading.signal === 'closed' && (wasOpen || before === 'open')) return 'closed';
  if (previous.year && reading.year && reading.year > previous.year && reading.year > now.getFullYear()) return 'new-year';
  return null;
}

export const CHANGE_TEXT = {
  opened: 'applications are open',
  'deadline-out': 'deadline published',
  'deadline-moved': 'deadline changed',
  'opening-date-out': 'opening date published',
  closed: 'applications closed',
  'new-year': 'page updated for the next edition',
};

/**
 * Refresh the official-page state for catalog programs. Failures keep the
 * previous reading. `readPages` (optional) is the AI second reader for pages
 * the patterns could not settle: it gets [{id, name, url, text}] and returns a
 * Map of id -> {signal, opensOn, opensApprox, deadline, snippet}. `state` is
 * the saved reading of each page.
 */
export async function checkCatalogPages(
  programs,
  { fetchPageText, now = new Date(), maxAgeDays = 3, force = false, save = true, hot = new Set(), mentions = new Map(), readPages = null, logger = console, state = loadCatalogState() } = {},
) {
  const today = dateKey(now);
  const due = programs.filter((entry) => {
    if (entry.status === 'discontinued' || (entry.tier ?? 0) < 1 || !pageCounts(entry, today)) return false;
    const previous = state[entry.id];
    if (force || !previous?.checkedAt || (previous.ok && previous.reader !== READER_VERSION)) return true;
    return (now.getTime() - Date.parse(previous.checkedAt)) / DAY_MS >= checkIntervalDays(entry, previous, now, { hot, maxAgeDays });
  });
  let ok = 0;
  let failed = 0;
  const changes = [];
  const fresh = new Map();

  await mapLimit(due, 8, async (entry) => {
    const urls = [...new Set([entry.applyUrl, entry.url].filter((url) => /^https?:\/\//.test(url ?? '')))];
    const readings = [];
    const texts = [];
    let lastError = null;
    for (const url of urls) {
      try {
        const text = await fetchPageText(url);
        if (text) {
          readings.push({ url, ...readOfficialPage(text, now) });
          texts.push(text);
        }
      } catch (error) {
        lastError = error.message;
      }
    }
    // Dates checked by hand stand as long as an official page still prints them: a page
    // also lists aid, interview and other rounds' dates, and those are easy to mix up.
    const anchor = { deadline: null, opensOn: null };
    const checked = { deadline: entry.cycle?.deadlineConfirmed ? isoDate(entry.cycle.deadline) : null, opensOn: entry.cycle?.opensConfirmed ? isoDate(entry.cycle.opensOn) : null };
    for (const key of ['deadline', 'opensOn']) if (checked[key] && checked[key] >= today && texts.some((text) => printsDate(text, checked[key]))) anchor[key] = checked[key];
    const differs = ['deadline', 'opensOn'].some((key) => checked[key] && checked[key] >= today && !anchor[key] && readings.some((reading) => reading[key] && reading[key] !== checked[key]));
    if (differs) {
      // Often the date is on another official page, the one it was taken from.
      for (const url of [...new Set((entry.evidence ?? []).map((item) => item.url))].filter((url) => /^https?:\/\//.test(url ?? '') && !urls.includes(url)).slice(0, 2)) {
        try {
          const text = await fetchPageText(url);
          for (const key of ['deadline', 'opensOn']) if (checked[key] && !anchor[key] && printsDate(text, checked[key])) anchor[key] = checked[key];
        } catch {
          // the page we did read stands
        }
      }
    }
    if (anchor.deadline && texts.some(saysExtended)) {
      // Moved: the later closing date on the page, within two months of the old one.
      const limit = dateKey(new Date(Date.parse(`${anchor.deadline}T12:00:00`) + 60 * DAY_MS));
      const later = texts.flatMap((text) => futureDeadlines(text, now)).filter((day) => day > anchor.deadline && day <= limit).sort();
      if (later.length) anchor.deadline = later.at(-1);
    }
    fresh.set(entry.id, { entry, readings, anchor, text: texts.join('\n'), error: readings.length ? null : lastError ?? 'empty page' });
  });

  // Second reader: only pages that matter soon and that the patterns left open.
  let aiRead = 0;
  const unsettled = [];
  for (const [id, page] of fresh) {
    const { readings, text } = page;
    if (!readings.length || text.length < 200) continue;
    const settled = readings.some((reading) => reading.signal && reading.signal !== 'weak-open') && readings.some((reading) => reading.deadline || reading.opensOn);
    if (settled) continue;
    const previous = state[id] ?? {};
    const cached = previous.aiHash === textHash(text) ? previous.aiAnswer : null;
    // Same page, already read by the AI: its answer still stands, until a date in it goes by.
    const opened = cached?.signal === 'opening' && !cached.opensApprox && cached.opensOn && cached.opensOn <= today;
    if (cached && !opened && !(cached.deadline && cached.deadline < today)) page.answer = cached;
    else unsettled.push(page);
  }
  if (readPages && unsettled.length) {
    const answers = await readPages(unsettled.map(({ entry, readings, text }) => ({ id: entry.id, name: entry.name, url: readings[0].url, text })));
    for (const page of unsettled) {
      const answer = answers.get(page.entry.id);
      if (!answer) continue;
      aiRead += 1;
      page.answer = answer;
    }
  }
  for (const page of fresh.values()) {
    const { readings, text, answer } = page;
    if (!answer) continue;
    readings.unshift({ url: readings[0].url, year: readings[0].year, ...answer, ai: true });
    page.aiHash = textHash(text);
  }

  for (const { entry, readings, anchor, error, aiHash, answer } of fresh.values()) {
    const previous = state[entry.id] ?? {};
    if (!readings.length) {
      failed += 1;
      state[entry.id] = { ...previous, checkedAt: now.toISOString(), ok: false, error, failures: (previous.failures ?? 0) + 1 };
      continue;
    }
    ok += 1;
    // Rows never read by this reader have nothing to compare with.
    const known = previous.reader === READER_VERSION && previous.lastReadAt ? previous : null;
    const rank = { open: 0, opening: 1, closed: 2, 'weak-open': 3 };
    const clear = readings.filter((reading) => reading.signal).sort((a, b) => rank[a.signal] - rank[b.signal]);
    const dated = clear.find((item) => item.signal === 'opening' && item.opensOn && !item.opensApprox && item.opensOn > today);
    const undatedOpen = clear[0]?.signal === 'open' && !clear[0].opensOn;
    const signalFrom = readings.find((item) => item.ai && item.signal) ?? (undatedOpen ? dated : null) ?? clear[0] ?? null;
    const deadline = readings.map((item) => item.deadline).filter(Boolean).sort()[0] ?? null;
    let reading = {
      signal: signalFrom?.signal ?? null,
      opensOn: signalFrom?.opensOn ?? readings.map((item) => item.opensOn).find(Boolean) ?? null,
      opensApprox: Boolean((signalFrom?.opensOn ? signalFrom : readings.find((item) => item.opensOn))?.opensApprox),
      deadline,
      deadlineApprox: readings.some((item) => item.deadline === deadline && item.deadlineApprox),
      snippet: signalFrom?.snippet ?? null,
      year: Math.max(0, ...readings.map((item) => item.year ?? 0)) || null,
    };
    if (anchor?.deadline) {
      reading.deadline = anchor.deadline;
      reading.deadlineApprox = false;
      // "Closed" next to a closing date still ahead is about another round.
      if (reading.signal === 'closed') reading.signal = null;
    }
    if (anchor?.opensOn) {
      reading.opensOn = anchor.opensOn;
      reading.opensApprox = false;
      if (anchor.opensOn > today) reading.signal = 'opening';
    }
    // A loading screen or a blank page is no news: keep what it said a few days ago.
    const isClear = Boolean(reading.signal) && reading.signal !== 'weak-open';
    const carry = !isClear && known?.signal && known.signal !== 'weak-open' && now.getTime() - Date.parse(known.signalAt ?? 0) <= STALE_DAYS * DAY_MS;
    if (carry) {
      reading = {
        ...reading,
        signal: known.signal,
        opensOn: known.opensOn,
        opensApprox: known.opensApprox,
        deadline: reading.deadline ?? (known.deadline >= today ? known.deadline : null),
        deadlineApprox: reading.deadline ? reading.deadlineApprox : known.deadlineApprox,
        snippet: known.snippet,
      };
    }
    const past = readings.map((item) => item.pastDeadline).filter(Boolean).sort().at(-1);
    const lastDeadline = reading.deadline >= today ? null : past ?? (known?.deadline && known.deadline < today ? known.deadline : known?.lastDeadline ?? null);
    const change = pageChange(known, reading, now);
    if (change) changes.push({ id: entry.id, name: entry.name, change, from: previous.signal ?? null, to: reading.signal, deadline: reading.deadline, opensOn: reading.opensOn });
    state[entry.id] = {
      checkedAt: now.toISOString(),
      lastReadAt: now.toISOString(),
      reader: READER_VERSION,
      ok: true,
      error: null,
      failures: 0,
      ...reading,
      lastSignal: isClear ? reading.signal : known?.lastSignal ?? null,
      signalAt: isClear ? now.toISOString() : known?.signalAt ?? null,
      lastDeadline,
      mention: previous.mention ?? null,
      snippet: reading.snippet?.slice(0, 200) ?? null,
      ai: Boolean(signalFrom?.ai),
      aiHash: aiHash ?? previous.aiHash ?? null,
      aiAnswer: answer ?? (aiHash ? null : previous.aiAnswer ?? null),
      openedAt: change === 'opened' ? now.toISOString() : reading.signal === 'open' ? known?.openedAt ?? null : null,
      change: change ?? previous.change ?? null,
      changedAt: change ? now.toISOString() : previous.changedAt ?? null,
      previous: change ? { signal: previous.signal ?? null, deadline: previous.deadline ?? null } : previous.previous ?? null,
    };
  }

  // Posts about a tracked program, kept as a hint on its card.
  for (const [id, item] of mentions) {
    state[id] = {
      ...(state[id] ?? {}),
      mention: { title: item.title, url: item.url, source: item.sourceName, at: item.publishedAt ?? now.toISOString() },
    };
  }

  if (save) saveCatalogState(state);
  if (due.length) logger.log?.(`[catalog] Checked ${due.length} official page(s): ${ok} read${aiRead ? ` (${aiRead} settled by AI)` : ''}, ${failed} failed, ${changes.length} changed.`);
  return { state, checked: due.length, ok, failed, changes };
}

function textHash(text) {
  return sha1(String(text ?? '').replace(/\d{1,2}:\d{2}(?::\d{2})?/g, '').replace(/\s+/g, ' ')).slice(0, 12);
}
