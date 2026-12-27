/**
 * Does this opportunity fit this person?
 *
 * Every check returns pass / fail / unknown with a sentence a human can read,
 * so the digest can say *why* something is in (or out) instead of guessing.
 *
 *   age      - age on the program start date vs the stated range
 *   country  - nationality / residence restrictions
 *   level    - high-school vs university / PhD / professional
 *   format   - online-only programs are out for an in-person profile
 *   funding  - fully funded and fee-free, or a renowned program whose aid
 *              can cover the full cost (catalog only)
 */
import { CONTEST_KINDS, parseDateIn } from './analyze.js';
import { FACTS_VERSION, detectDelivery, detectLevels, extractAgePolicy } from './eligibility.js';
import { checkGeo, extractGeo, geoFromSummary } from './geo.js';
import { ageOn, interestMatches, profileCodes } from './profile.js';
import { dateKey } from './util.js';

export { FACTS_VERSION };

function addDays(iso, days) {
  const [y, m, d] = iso.split('-').map(Number);
  return dateKey(new Date(y, m - 1, d + days));
}

function itemText(item) {
  return [item.title, item.summary, item.pageText].filter(Boolean).join('\n');
}

const US_CLUB = /\b(?:DECA|FBLA|BPA|HOSA|SkillsUSA|FCCLA|FFA|TSA|4-H|Science Olympiad \(Division)\b/;

/**
 * Facts the matcher needs. New items carry them from classify()/the AI pass;
 * items stored by older versions are re-derived from title + summary.
 */
export function itemFacts(item) {
  const text = itemText(item);
  const trusted = item.factsVersion === FACTS_VERSION;
  const age =
    trusted && (item.minAge != null || item.maxAge != null)
      ? { minAge: item.minAge ?? null, maxAge: item.maxAge ?? null, label: item.ageLabel ?? null }
      : (() => {
          const parsed = extractAgePolicy(text);
          return { minAge: parsed.minAge, maxAge: parsed.maxAge, label: parsed.label };
        })();
  const format = trusted && item.format ? item.format : detectDelivery(text).format;
  // "Not stated" is no answer: read the text again, it may say so in words learned later.
  const known = trusted && item.geo && item.geo.restricted != null;
  let read = known ? null : extractGeo(`${item.title ?? ''}\n${text}`);
  // The AI's one line often says it ("for US 11th graders") where its list of countries stayed empty.
  if (read && read.restricted == null) read = geoFromSummary(item.tldr) ?? read;
  // Contests of the US career clubs are for members of a chapter at your school.
  if (read && read.restricted == null && US_CLUB.test(item.title ?? '')) read = { restricted: true, allowed: ['US'], except: [], evidence: 'for members of a US school club' };
  const geo = known || (trusted && item.geo && read.restricted == null) ? item.geo : read;
  const levels =
    trusted && Array.isArray(item.levels) ? item.levels : detectLevels({ title: item.title, text }).levels;
  return { age, format, geo, levels };
}

export function programStartOf(item, now = new Date()) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(item.programStart ?? ''))) return item.programStart;
  if (item.eventDate) {
    const parsed = parseDateIn(String(item.eventDate), now);
    if (parsed) return parsed;
  }
  return null;
}

function rangeLabel(minAge, maxAge, fallback) {
  if (fallback) return fallback;
  if (minAge != null && maxAge != null) return `ages ${minAge}–${maxAge}`;
  if (minAge != null) return `${minAge}+`;
  if (maxAge != null) return `under ${maxAge + 1}`;
  return 'age not stated';
}

/** Age on the start date (or across the application window when no start date is known). */
export function checkAge(profile, { minAge = null, maxAge = null, label = null } = {}, { start = null, deadline = null, now = new Date(), levels = [] } = {}) {
  if (minAge == null && maxAge == null) {
    return { result: 'unknown', text: 'Age limit not stated' };
  }
  const dates = start ? [start] : [deadline ?? dateKey(now), addDays(deadline ?? dateKey(now), 200)];
  const ages = [...new Set(dates.map((date) => ageOn(profile, date)))];
  const ok = (age) => (minAge == null || age >= minAge) && (maxAge == null || age <= maxAge);
  const passes = ages.map(ok);
  const range = rangeLabel(minAge, maxAge, label);
  const when = start ? 'at the start' : 'when it runs';

  // "Under 30" with no minimum usually means adults: do not treat it as a yes.
  if (minAge == null && maxAge != null && maxAge >= 20 && !levels.includes('high-school')) {
    if (passes.every((value) => !value)) {
      return { result: 'fail', text: `You'll be ${ages.join('–')}; ${range}` };
    }
    return { result: 'unknown', text: `${range.replace(/^\w/, (c) => c.toUpperCase())}; minimum age not stated` };
  }
  if (passes.every(Boolean)) return { result: 'pass', text: `Age ${ages.join('–')} ${when} (${range})` };
  if (passes.every((value) => !value)) {
    return {
      result: 'fail',
      text: `You'll be ${ages.join('–')} ${when}; needs ${range}`,
      tooYoung: minAge != null && ages.every((age) => age < minAge),
    };
  }
  return { result: 'unknown', text: `Age ${ages.join('/')} ${when}; ${range} — depends on the cutoff date` };
}

const LEVEL_TEXT = {
  undergraduate: 'university students',
  graduate: "master's / graduate students",
  phd: 'PhD students and postdocs',
  professional: 'professionals',
};

export function checkLevel(profile, levels, { startYear = null } = {}) {
  if (!levels?.length) return { result: 'unknown', text: 'Education level not stated' };
  if (profile.educationLevel !== 'high-school') {
    return levels.includes(profile.educationLevel)
      ? { result: 'pass', text: `For ${LEVEL_TEXT[profile.educationLevel] ?? profile.educationLevel}` }
      : { result: 'unknown', text: `For ${levels.join(', ')}` };
  }
  if (levels.includes('high-school')) return { result: 'pass', text: 'Open to high-school students' };
  if (levels.length === 1 && levels[0] === 'undergraduate' && profile.classOf && startYear && startYear >= profile.classOf) {
    return { result: 'unknown', text: `For university students; starts ${startYear}, after you finish school` };
  }
  const names = levels.map((level) => LEVEL_TEXT[level] ?? level);
  return { result: 'fail', text: `For ${names.join(' / ')}${profile.classOf ? ` — you finish school in ${profile.classOf}` : ''}` };
}

/**
 * @param {object} what  kind of opportunity, and whether it is worth entering
 *   from home (a prize, or a name that carries weight). "No online programs"
 *   is about sitting in video calls, not about sending an essay to a contest.
 */
export function checkFormat(profile, format, { kind = null, worthwhile = false } = {}) {
  if (CONTEST_KINDS.includes(kind) && format !== 'in-person' && !(format === 'hybrid' && profile.formats?.includes('hybrid'))) {
    if (worthwhile) return { result: 'pass', text: 'You enter from home' };
    if (format === 'online') return { result: 'fail', text: 'Online contest without a real prize' };
  }
  if (!format || format === 'unknown') return { result: 'unknown', text: 'Format not stated' };
  if ((profile.formats ?? []).includes(format)) {
    return { result: 'pass', text: format === 'hybrid' ? 'Has an in-person part' : 'In person' };
  }
  if (format === 'online') return { result: 'fail', text: 'Online only' };
  return { result: 'fail', text: `Format: ${format}` };
}

/* ------------------------------------------------------------------------ */
/* Money                                                                    */
/* ------------------------------------------------------------------------ */

const SYMBOLS = { USD: '$', GBP: '£', EUR: '€', CHF: 'CHF ', PLN: 'PLN ' };

export function money(value) {
  if (!value || value.amount == null) return null;
  const symbol = SYMBOLS[value.currency] ?? `${value.currency ?? ''} `;
  return `${symbol}${Number(value.amount).toLocaleString('en-US')}`;
}

/** One human line describing what a catalog program costs. */
export function costLine(cost = {}) {
  const parts = [];
  switch (cost.model) {
    case 'fully-funded':
      parts.push({ true: 'Fully funded, travel included', partly: 'Fully funded, part of the travel too', false: 'Fully funded (you pay travel)' }[cost.travelCovered] ?? 'Fully funded');
      break;
    case 'free':
      parts.push({ true: 'Free, travel covered', partly: 'Free, part of the travel covered' }[cost.travelCovered] ?? 'Free');
      break;
    case 'free-no-travel':
      parts.push('Free (you pay travel)');
      break;
    case 'tuition-with-aid': {
      const tuition = money(cost.tuition);
      const aid =
        cost.aid === 'full-for-all'
          ? 'aid covers it for everyone admitted'
          : cost.aid === 'up-to-full'
            ? 'need-based aid up to the full cost'
            : cost.aid === 'partial'
              ? 'partial aid only'
              : 'no aid';
      parts.push(`${tuition ?? 'Tuition'} · ${aid}${cost.aidForInternational === false ? ' (not for internationals)' : ''}`);
      if (cost.travelCovered === false) parts.push('travel not covered');
      else if (cost.travelCovered === true || cost.travelCovered === 'partly') parts.push(cost.travelCovered === true ? 'travel covered' : 'some travel help');
      break;
    }
    case 'paid-no-aid':
      parts.push(`${money(cost.tuition) ?? 'Paid'} · no aid`);
      break;
    default:
      if (money(cost.tuition)) parts.push(money(cost.tuition));
  }
  const fee = money(cost.applicationFee);
  if (fee && cost.applicationFee.amount > 0) {
    parts.push(`${fee} ${cost.applicationFee.label ?? 'application fee'}${cost.applicationFee.waivable ? ' (waivable)' : ''}`);
  }
  return parts.join(' · ');
}

/**
 * Funding rule for a catalog program.
 * fees: 'fully-funded' → only free/fully funded
 *       'aid-covers-full' → paid programs only when need-based aid can cover all of it
 *       'any' → anything renowned, cost shown
 */
export function checkCatalogCost(profile, entry) {
  const cost = entry.cost ?? {};
  const line = costLine(cost) || 'Cost not published';
  const free = ['free', 'fully-funded', 'free-no-travel'].includes(cost.model);
  if (free) return { result: 'pass', text: line };
  if ((entry.tier ?? 0) < 1) return { result: 'fail', text: `Paid, non-selective (${line})` };
  if (profile.fees === 'any') return { result: 'pass', text: line };
  if (profile.fees === 'fully-funded') return { result: 'fail', text: `Not free: ${line}` };
  if ((entry.tier ?? 9) > profile.paidMinTier) return { result: 'fail', text: `Paid and not selective enough (${line})` };
  if (cost.model === 'tuition-with-aid') {
    const coversAll = cost.aid === 'up-to-full' || cost.aid === 'full-for-all';
    if (coversAll && cost.aidForInternational !== false) {
      return { result: cost.aidForInternational === true ? 'pass' : 'unknown', text: line };
    }
    return { result: 'fail', text: `Aid can't cover it all: ${line}` };
  }
  if (cost.model === 'paid-no-aid') return { result: 'fail', text: `No aid: ${line}` };
  return { result: 'unknown', text: line };
}

function checkItemFunding(item) {
  if (item.lane === 'open') {
    if (item.applicationFee === 'charged') return { result: 'fail', text: 'Charges a fee' };
    const label = item.freeToEnter === true || !CONTEST_KINDS.includes(item.kind) ? 'Free' : 'No entry fee mentioned';
    return { result: 'pass', text: item.prize ? `${label} · ${item.prize}` : label };
  }
  if (item.status === 'accepted' || item.status === undefined) {
    if (item.applicationFee === 'charged') return { result: 'fail', text: 'Charges a fee' };
    if (item.fullyFunded === false) return { result: 'fail', text: 'Not fully funded' };
    return {
      result: 'pass',
      text: item.applicationFee === 'none-stated' ? 'Fully funded · no application fee' : 'Fully funded · no fee mentioned',
    };
  }
  return { result: 'fail', text: item.reason ?? 'Not fully funded' };
}

/* ------------------------------------------------------------------------ */
/* Verdict                                                                  */
/* ------------------------------------------------------------------------ */

const CATEGORY = { age: 'age', country: 'country', level: 'level', format: 'online', funding: 'funding' };

function verdictOf(checks) {
  const fails = Object.entries(checks).filter(([, check]) => check.result === 'fail');
  if (fails.length) {
    return {
      verdict: 'ineligible',
      blockers: fails.map(([key, check]) => ({ key: CATEGORY[key] ?? key, text: check.text })),
    };
  }
  const confirmed = checks.age?.result === 'pass' || checks.level?.result === 'pass';
  return { verdict: confirmed ? 'eligible' : 'unclear', blockers: [] };
}

/** Plain list of what passed, for the "why you qualify" line. */
export function passReasons(checks) {
  return Object.values(checks)
    .filter((check) => check.result === 'pass')
    .map((check) => check.text);
}

export function openQuestions(checks) {
  return Object.values(checks)
    .filter((check) => check.result === 'unknown')
    .map((check) => check.text);
}

/**
 * Match an aggregator item (stored or freshly classified) against a profile.
 */
export function matchItem(item, profile, { now = new Date() } = {}) {
  const facts = itemFacts(item);
  const start = programStartOf(item, now);
  const startYear = start ? Number(start.slice(0, 4)) : null;
  const checks = {
    age: checkAge(profile, facts.age, { start, deadline: item.deadline, now, levels: facts.levels }),
    country: checkGeo(facts.geo, profileCodes(profile)),
    level: checkLevel(profile, facts.levels, { startYear }),
    format: checkFormat(profile, facts.format, { kind: item.kind, worthwhile: (item.renown ?? 0) >= 2 || Boolean(item.prize) }),
    funding: checkItemFunding(item),
  };
  const { verdict, blockers } = verdictOf(checks);

  const text = `${item.title ?? ''} ${item.summary ?? ''}`;
  const interests = interestMatches(profile, text);
  const renown = Number.isFinite(item.renown) ? item.renown : 0;
  let score = 20 + Math.min(3, interests.length) * 8 + renown * 10;
  if (checks.format.result === 'pass') score += 5;
  if (checks.country.result === 'pass') score += 3;
  if (verdict === 'eligible') score += 10;

  return { verdict, blockers, checks, interests, score, facts, start };
}
