/**
 * The digest when a profile exists: only what this person can apply to, in
 * date order, one plain sentence per row.
 */
import { CONTEST_KINDS, isEstimatedDeadline } from './analyze.js';
import { findProgram } from './catalog.js';
import { hostOf } from './digest.js';
import { actionLinks, firstShown, stateOf } from './decisions.js';
import { matchItem, openQuestions, passReasons } from './match.js';
import { ageOn } from './profile.js';
import { weighPost, weighProgram } from './relevance.js';
import { coreName, dateKey, daysUntil, escapeHtml, formatDate, similarTitles, truncate } from './util.js';

const TIER_LABEL = { 1: 'Flagship', 2: 'Selective', 3: 'Solid' };
const DROP_LABEL = {
  level: 'university/PhD-level',
  country: 'nationality-restricted',
  online: 'online-only',
  age: 'wrong age',
  funding: 'not fully funded',
};
const KIND_LABEL = {
  'summer-program': 'Summer program',
  camp: 'Camp',
  competition: 'Competition',
  olympiad: 'Olympiad',
  essay: 'Essay prize',
  'content-challenge': 'Content challenge',
  hackathon: 'Hackathon',
  scholarship: 'Scholarship',
  'school-abroad': 'School abroad',
  fellowship: 'Fellowship',
  research: 'Research',
  volunteering: 'Volunteering',
  exchange: 'Exchange',
  conference: 'Conference',
  grant: 'Grant',
  'university-prep': 'University prep',
  internship: 'Internship',
};
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const OPENED_DAYS = 5;

function shortList(values, max = 3) {
  return values.slice(0, max).join(' · ');
}

const monthOf = (iso) => (iso ? `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}` : 'Date not out yet');

function countdown(days) {
  if (days <= 0) return 'today';
  if (days === 1) return 'tomorrow';
  return `${days} days left`;
}

/** The one date that matters on a row, and how sure it is. */
export function dateBadge(next, { fallback = 'No date given', now = new Date() } = {}) {
  if (!next?.date) return { text: fallback, short: '', tone: 'neutral' };
  const days = daysUntil(next.date, now);
  const about = `~${MONTHS[Number(next.date.slice(5, 7)) - 1].slice(0, 3)} ${next.date.slice(0, 4)}`;
  if (next.kind === 'passed') return { text: `Date passed on ${formatDate(next.date)}: sent it, or missed it?`, short: formatDate(next.date), tone: 'urgent' };
  if (next.kind === 'opened') {
    const opened = next.approx ? `around ${monthOf(next.date)}` : formatDate(next.date);
    return { text: `Opened ${opened}, check if still open`, short: next.approx ? about : formatDate(next.date), tone: 'neutral' };
  }
  if (next.kind === 'opens') {
    if (next.approx) return { text: `Opens around ${monthOf(next.date)}`, short: about, tone: 'neutral' };
    const soon = days <= 14;
    return { text: `Opens ${formatDate(next.date)}${soon ? ` · in ${days} day${days === 1 ? '' : 's'}` : ''}`, short: formatDate(next.date), tone: soon ? 'soon' : 'neutral' };
  }
  if (next.kind === 'step') {
    return { text: `${formatDate(next.date)} · ${days <= 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`}`, short: formatDate(next.date), tone: days <= 7 ? 'urgent' : days <= 21 ? 'soon' : 'neutral' };
  }
  if (next.approx) return { text: `Due around ${monthOf(next.date)} · confirm`, short: about, tone: 'neutral' };
  return { text: `Due ${formatDate(next.date)} · ${countdown(days)}`, short: formatDate(next.date), tone: days <= 7 ? 'urgent' : days <= 21 ? 'soon' : 'open' };
}

function pastLine(past) {
  if (!past) return '';
  const when = past.when ? `${past.when}: ` : '';
  return truncate(`${when}${past.result ?? { no: 'not selected', missed: 'not sent', won: 'you got it' }[past.status] ?? ''}${past.lesson ? `. ${past.lesson}` : ''}`.replace(/\.\./g, '.'), 220);
}

function catalogCard(result, now, past = null) {
  const { entry, cycle, live } = result;
  const notes = [];
  if (entry.eligibility?.notes) notes.push(entry.eligibility.notes);
  if (entry.team) notes.push(`Team: ${entry.team}.`);
  if (entry.confidence < 0.6) notes.push('Some details came from secondary sources.');
  if (live?.ok === false && (live.failures ?? 0) >= 3) notes.push('The watcher cannot read this page, so check it yourself.');
  const mentioned = live?.mention && (daysUntil(String(live.mention.at).slice(0, 10), now) ?? -99) >= -10 ? `${live.mention.source} posted about it: "${truncate(live.mention.title, 80)}"` : '';
  if (mentioned && cycle.status !== 'open') notes.unshift(`${mentioned}.`);
  const url = entry.applyUrl || entry.url;
  const next = cycle.next ?? null;
  // The opening day passed with no word from the page: the cycle says so itself.
  const checkNow = !result.laterYear && cycle.checkNow === true;
  return {
    kind: 'catalog',
    id: entry.id,
    title: entry.name,
    tldr: entry.tldr ?? null,
    url,
    infoUrl: entry.url,
    host: hostOf(url),
    kindLabel: KIND_LABEL[entry.kind] ?? null,
    meta: [KIND_LABEL[entry.kind], entry.host, entry.location].filter(Boolean).join(' · '),
    place: entry.location ?? null,
    tier: entry.tier,
    tierLabel: TIER_LABEL[entry.tier] ?? null,
    badge: dateBadge(next, { now, fallback: checkNow ? cycle.badge : cycle.status === 'open' ? 'Open · no deadline given' : cycle.status === 'closed' ? 'Closed · next date not out' : 'Date not out yet' }),
    next,
    checkNow,
    month: checkNow ? 'Check now' : monthOf(next?.date),
    when: entry.cycle?.programDates ?? null,
    cycleNote: entry.cycle?.lastCycle ?? null,
    reward: entry.reward ?? null,
    bonus: entry.polishUni ?? null,
    cost: result.cost,
    why: shortList(passReasons(result.checks).filter((text) => text !== result.cost), 3),
    questions: shortList(openQuestions(result.checks), 2),
    past: pastLine(past),
    note: truncate(notes.slice(0, 2).join(' '), 260),
    deadline: cycle.deadline ?? null,
    open: cycle.status === 'open',
    justOpened: cycle.status === 'open' && [cycle.openedOn, live?.openedAt?.slice(0, 10)].some((date) => openedLately(date, now)),
    year: result.year,
    laterYear: result.laterYear ?? null,
    score: result.score,
    actionUrl: url,
    actionLabel: `Apply on ${shortHost(url)}`,
  };
}

const openedLately = (date, now) => Boolean(date) && (daysUntil(date, now) ?? -99) >= -OPENED_DAYS && daysUntil(date, now) <= 0;

/** One bad row must never stop the daily email: log it and leave it out. */
function safely(label, build) {
  try {
    return build();
  } catch (error) {
    console.warn(`[digest] Left out ${label}: ${error.message}`);
    return null;
  }
}

const YEARLY_KINDS = [...CONTEST_KINDS.filter((kind) => kind !== 'hackathon'), 'camp', 'summer-program', 'school-abroad', 'scholarship'];

/** Between two rounds: when a yearly one should be back, from what its page says or from its last deadline. */
function roundAhead(item, now) {
  const today = dateKey(now);
  let due = item.lastDeadline ?? null;
  while (due && due <= today) due = `${Number(due.slice(0, 4)) + 1}${due.slice(4)}`;
  const opens = item.nextOpens ? `${item.nextOpens}-01` : null;
  // A yearly deadline that falls before the "next opening" means a round lies in between: never announce it too late.
  if (opens && !(due && due < opens && opens > today)) return { date: opens, kind: opens > today ? 'opens' : 'opened', approx: true };
  // A youth exchange or a grant round may never be repeated: only yearly kinds get a guess.
  return due && (opens || YEARLY_KINDS.includes(item.kind)) ? { date: due, kind: 'deadline', approx: true } : null;
}

const isClosed = (item, now) => item.callState === 'closed' && !(item.deadline && item.deadline >= dateKey(now)) && !(item.opensOn && item.opensOn > dateKey(now));

function itemCard(item, match, now) {
  const actionUrl = item.applyUrl || item.url;
  const opensLater = item.opensOn && item.opensOn > dateKey(now);
  const closed = isClosed(item, now);
  const next = closed ? roundAhead(item, now) : opensLater ? { date: item.opensOn, kind: 'opens', approx: false } : item.deadline ? { date: item.deadline, kind: 'deadline', approx: item.deadlineUnconfirmed === true || isEstimatedDeadline(item) } : null;
  return {
    kind: 'item',
    id: item.id,
    title: item.title,
    tldr: item.tldr ?? null,
    url: item.url,
    host: hostOf(item.url),
    kindLabel: KIND_LABEL[item.kind] ?? null,
    meta: [KIND_LABEL[item.kind] ?? item.category, item.location, item.sourceName].filter(Boolean).join(' · '),
    place: item.location ?? null,
    badge: dateBadge(next, { now, fallback: closed ? 'Closed now, next date not out yet' : item.deadlineLabel ?? 'No deadline given' }),
    next,
    month: monthOf(next?.date),
    when: item.eventDate ?? null,
    cost: match.checks.funding.text,
    why: shortList(passReasons(match.checks).filter((text) => text !== match.checks.funding.text), 3),
    questions: shortList(openQuestions(match.checks), 2),
    note: item.sourceType === 'instagram' && !item.applyUrl ? 'Instagram post: use the link in bio.' : '',
    deadline: item.deadline ?? null,
    open: !opensLater && !closed,
    justOpened: !opensLater && !closed && openedLately(item.opensOn, now),
    firstSeen: item.firstSeen,
    score: match.score,
    actionUrl,
    actionLabel: `Open on ${shortHost(actionUrl)}`,
  };
}

/** A card for something in your history that has no catalog card of its own. */
/** Same page, same closing date: one call under two names. */
function pageKey(url) {
  try {
    const { hostname, pathname } = new URL(url);
    const path = pathname.replace(/\/+$/, '');
    return path ? `${hostname.replace(/^www\./, '')}${path}`.toLowerCase() : null;
  } catch {
    return null;
  }
}

function historyCard(item, now, { next = null, fallback }) {
  return {
    kind: 'history',
    id: item.id,
    key: `h:${item.id}`,
    title: item.name,
    tldr: item.tldr ?? item.program?.entry?.tldr ?? null,
    url: item.url,
    host: item.url ? hostOf(item.url) : null,
    kindLabel: KIND_LABEL[item.kind] ?? null,
    meta: KIND_LABEL[item.kind] ?? '',
    badge: dateBadge(next, { now, fallback }),
    next,
    month: monthOf(next?.date),
    past: pastLine(item),
    deadline: next?.kind === 'deadline' ? next.date : null,
    score: 60,
    actionUrl: item.url,
    actionLabel: item.url ? `Open ${shortHost(item.url)}` : null,
  };
}

/** Date order; rows to check now go first, other rows without a date last, best first. */
export function byDate(a, b) {
  const sortKey = (card) => card.next?.date ?? (card.checkNow ? '' : '9999-12-31');
  const left = sortKey(a);
  const right = sortKey(b);
  return left.localeCompare(right) || (a.tier ?? 9) - (b.tier ?? 9) || (b.score ?? 0) - (a.score ?? 0);
}

/**
 * Host for button labels: "european-youth-event.europarl.europa.eu" → "europa.eu".
 * Short hosts stay as they are; "ox.ac.uk"-style suffixes keep three labels.
 */
function shortHost(url) {
  const host = hostOf(url);
  if (!host || host.length <= 24) return host;
  const labels = host.split('.');
  const keep = labels.length >= 3 && labels.at(-1).length === 2 && labels.at(-2).length <= 3 ? 3 : 2;
  return labels.slice(-keep).join('.');
}

export const programKey = (id) => `p:${id}`;

/**
 * Build the tracker-style digest.
 *
 * Every card belongs to one bucket, decided in this order:
 *   hidden (dismissed or snoozed by you) → sent → due soon (≤14 days, and
 *   anything you started) → just opened → new to you → open now → opening
 *   next → try again → when you are older → maybe.
 * Inside every bucket the order is the calendar.
 *
 * @param {object} args
 * @param {object[]} args.accepted   stored items
 * @param {object[]} args.catalog    evaluateCatalog() results
 * @param {object}   args.history    evaluateHistory() result
 * @param {object}   args.decisions  loadDecisions() result
 * @param {boolean|object} args.links  false to omit action links, or actionLinks() options
 */
export function preparePersonalDigest({
  now = new Date(),
  profile,
  accepted = [],
  catalog = [],
  history = null,
  decisions = { items: {}, shown: {} },
  stats = {},
  changes = [],
  links = {},
}) {
  const today = dateKey(now);
  const past = history?.past ?? new Map();
  const open = accepted.filter((item) => !item.dropped && (!item.deadline || (daysUntil(item.deadline, now) ?? 0) >= 0));
  // What you applied to stays under "Sent" after its deadline.
  const sent = accepted.filter((item) => !item.dropped && !open.includes(item) && stateOf(decisions, item.id, now) === 'applied');
  const entries = catalog.map((result) => result.entry);
  const known = new Set(entries.map((entry) => entry.id));

  const listed = [];
  const comingUp = [];
  const planAhead = [];
  const maybe = [];
  const again = [];
  const applied = [];
  const small = [];
  const dropped = {};
  const keptByYou = (key) => ['saved', 'applied'].includes(stateOf(decisions, key, now));

  // The same page with the same closing date is the same call, whatever a post named it.
  const programPages = new Map();
  for (const result of catalog) {
    for (const url of [result.entry.url, result.entry.applyUrl]) {
      const page = pageKey(url);
      if (page && result.cycle?.deadline) programPages.set(`${page}|${result.cycle.deadline}`, result.entry.id);
    }
  }
  // Same name and the same closing month: the post is about a program that has its own card.
  const programNames = catalog
    .filter((result) => result.cycle?.deadline)
    .map((result) => ({ name: result.entry.name, core: coreName(result.entry.name), month: result.cycle.deadline.slice(0, 7) }));
  const isProgram = (item) =>
    programNames.some((program) => program.month === item.deadline.slice(0, 7) && (program.core === coreName(item.title) || similarTitles(program.name, item.title)));
  const postPages = new Set();
  // One site, one name, one page name and no second date: the same call found at two addresses.
  const postNames = new Map();
  const datedFirst = [...open].sort((a, b) => Number(!a.deadline) - Number(!b.deadline));

  for (const item of [...datedFirst, ...sent]) {
    safely(`post ${item.id}`, () => {
      // Shown as its catalog card. Older finds are looked up again: the catalog grows.
      if (item.catalogId ? known.has(item.catalogId) : findProgram(item.title, entries)) return;
      const page = item.deadline ? pageKey(item.applyUrl ?? item.url) : null;
      if (page && !keptByYou(item.id)) {
        const call = `${page}|${item.deadline}`;
        if (programPages.has(call) || postPages.has(call)) return;
        postPages.add(call);
      }
      if (item.deadline && !keptByYou(item.id)) {
        const call = `${coreName(item.title)}|${item.deadline}`;
        if (isProgram(item) || (coreName(item.title).includes(' ') && postPages.has(call))) return;
        postPages.add(call);
      }
      const parts = pageKey(item.url)?.split('/') ?? [];
      const name = coreName(item.title);
      if (parts.length > 1 && name.includes(' ') && !keptByYou(item.id)) {
        const own = `${parts[0]}|${parts.at(-1)}|${name}`;
        const before = postNames.get(own);
        if (before !== undefined && (!item.deadline || before === item.deadline)) return;
        if (before === undefined) postNames.set(own, item.deadline ?? null);
      }
      const match = matchItem(item, profile, { now });
      const minor = match.verdict !== 'ineligible' && !keptByYou(item.id) && !weighPost(item, match, profile, now).main;
      const closed = isClosed(item, now);
      if (minor || (closed && match.verdict !== 'ineligible' && !roundAhead(item, now) && !keptByYou(item.id))) small.push(itemCard(item, match, now));
      else if (match.verdict === 'eligible') (closed || (item.opensOn && item.opensOn > today) ? comingUp : listed).push(itemCard(item, match, now));
      else if (match.verdict === 'unclear') maybe.push(itemCard(item, match, now));
      else {
        const key = match.blockers[0]?.key ?? 'other';
        dropped[key] = (dropped[key] ?? 0) + 1;
      }
    });
  }

  const todo = history?.todo ?? [];
  // Two unfinished things can belong to one program: each keeps its own row, name and date.
  const perProgram = new Map();
  for (const item of todo) if (item.programId) perProgram.set(item.programId, (perProgram.get(item.programId) ?? 0) + 1);
  const retry = new Map((history?.again ?? []).filter((item) => item.programId).map((item) => [item.programId, item]));
  for (const result of catalog) {
    const { id } = result.entry;
    if (perProgram.has(id) || history?.submitted?.has(id)) continue; // handled below
    safely(`program ${id}`, () => {
      const card = () => ({ ...catalogCard(result, now, past.get(id)), key: programKey(id) });
      const doable = result.verdict === 'eligible' || result.verdict === 'later' || result.verdict === 'unclear';
      if (doable && !retry.has(id) && !past.has(id) && !keptByYou(programKey(id)) && !weighProgram(result, profile).main) small.push(card());
      else if (retry.has(id) && doable && !(result.verdict === 'eligible' && result.cycle.status === 'open')) again.push(card());
      else if (result.verdict === 'eligible') (result.cycle.status === 'open' ? listed : comingUp).push(card());
      else if (result.verdict === 'later') planAhead.push(card());
      else if (result.verdict === 'unclear' && result.entry.tier >= 1 && result.cycle.status !== 'closed') maybe.push(card());
    });
  }

  // Your own applications.
  const started = [];
  for (const item of todo) {
    safely(`application ${item.id}`, () => {
      // A skipped, paused or discontinued program has no cycle: show your own notes only.
      const result = item.program;
      const base = result?.cycle ? catalogCard(result, now, item) : historyCard(item, now, { fallback: 'Not sent yet' });
      const shared = perProgram.get(item.programId) > 1;
      if (shared) Object.assign(base, { key: `h:${item.id}`, title: item.name });
      else if (result) base.key = programKey(item.programId);
      const next = item.overdue
        ? { date: item.passedOn, kind: 'passed', approx: false }
        : item.due
          ? { date: item.due, kind: 'deadline', approx: false }
          : result?.cycle?.next ?? null;
      started.push({ ...base, next, month: monthOf(next?.date), badge: dateBadge(next, { now, fallback: 'Not sent yet' }), deadline: next?.kind === 'deadline' ? next.date : null, started: true, overdue: item.overdue === true, flag: item.flag, past: pastLine(item), step: item.nextStep });
    });
  }
  for (const item of history?.waiting ?? []) {
    safely(`application ${item.id}`, () => {
      const next = item.nextDate && item.nextDate >= today ? { date: item.nextDate, kind: 'step', approx: false } : null;
      applied.push({ ...historyCard(item, now, { next, fallback: 'Waiting to hear back' }), step: item.nextStep, state: 'applied', fromHistory: true, programId: item.programId });
    });
  }
  for (const item of history?.again ?? []) {
    safely(`application ${item.id}`, () => {
      if (item.programId && known.has(item.programId)) {
        const verdict = item.program?.verdict;
        if (verdict === 'eligible' || verdict === 'later' || verdict === 'unclear') return; // its catalog card carries the story
      }
      if (item.program?.verdict === 'inactive') return;
      // Too old or the wrong country is final. The price is yours to weigh: you tried once knowing it.
      if (item.program?.verdict === 'ineligible' && (item.program.blockers ?? []).some((blocker) => blocker.key !== 'funding')) return;
      again.push(historyCard(item, now, { next: item.next, fallback: 'Next date not out yet' }));
    });
  }

  // Apply your decisions.
  const hidden = { dismissed: 0, snoozed: 0 };
  const decorate = (cards) =>
    cards.filter((card) => {
      card.key ??= card.id;
      const state = stateOf(decisions, card.key, now);
      if (state === 'dismissed' || state === 'snoozed') {
        hidden[state] += 1;
        return false;
      }
      if (state === 'applied') {
        const over = card.next?.kind === 'passed' || (card.next?.kind === 'deadline' && card.next.date < today);
        applied.push({
          ...card,
          state,
          // Sent now: nothing is left to finish or to ask about.
          ...(card.started ? { started: false, overdue: false, flag: null, step: null } : {}),
          ...(over ? { next: null, month: monthOf(null), badge: dateBadge(null, { fallback: 'Waiting to hear back' }) } : {}),
        });
        return false;
      }
      card.saved = state === 'saved';
      const shown = firstShown(decisions, card.key);
      card.isNew = !shown || shown === today;
      return true;
    });
  const pool = {
    started: decorate(started),
    listed: decorate(listed),
    comingUp: decorate(comingUp),
    again: decorate(again),
    planAhead: decorate(planAhead),
    maybe: decorate(maybe),
    small: decorate(small),
  };

  // A press outlives its row: a post that was pruned or a program that no longer
  // fits you is still something you sent.
  for (const [key, record] of Object.entries(decisions?.items ?? {})) {
    if (record.action !== 'applied' || !record.title) continue;
    if (applied.some((card) => card.key === key || card.title === record.title || (card.programId && programKey(card.programId) === key))) continue;
    applied.push({ kind: 'history', id: key, key, title: record.title, tldr: null, badge: dateBadge(null, { fallback: 'Waiting to hear back' }), next: null, month: monthOf(null), state: 'applied' });
  }

  const placed = new Set();
  const take = (cards, predicate) =>
    cards
      .filter((card) => {
        if (placed.has(card.key) || !predicate(card)) return false;
        placed.add(card.key);
        return true;
      })
      .sort(byDate);

  const dueSoon = take([...pool.started, ...pool.listed], (card) => card.started || (card.deadline && daysUntil(card.deadline, now) <= 14));
  // A program we are unsure about is still announced when it opens: nothing else would say so.
  const unclearOpened = [...pool.maybe, ...pool.again].filter((card) => card.kind === 'catalog' && !card.laterYear);
  const opened = take([...pool.listed, ...unclearOpened], (card) => card.justOpened);
  const fresh = take(pool.listed, (card) => card.isNew);
  const yourList = take(pool.listed, () => true);
  const upcoming = take(pool.comingUp, () => true);
  const retries = take(pool.again, () => true);
  const later = take(pool.planAhead, () => true);
  const unsure = take(pool.maybe, () => true);
  const smaller = take(pool.small, () => true);
  // Nothing you entered before is news, and neither is the long tail.
  for (const card of [...smaller, ...retries]) card.isNew = false;
  applied.sort(byDate);

  // When rows must be cut, what you started goes last, and under "Maybe" what is open
  // or closing now, official programs first, is what stays.
  for (const card of dueSoon) if (card.started) card.rank = -1;
  for (const card of unsure) {
    const now14 = (card.kind === 'catalog' && card.open) || (card.deadline && daysUntil(card.deadline, now) <= 14);
    card.rank = (now14 ? 0 : 2000) + (card.kind === 'catalog' ? 0 : 1000) - (card.score ?? 0);
  }

  // Action links (signed, handled by the hosted site), when configured.
  const linkOptions = links === false ? null : { now, ...(links ?? {}) };
  const attach = (cards, actions) => {
    if (!linkOptions) return cards;
    for (const card of cards) {
      card.actions = actionLinks(card.key, card.title, actions ? { ...linkOptions, actions } : linkOptions);
    }
    return cards;
  };
  for (const cards of [dueSoon, opened, fresh, yourList, unsure, smaller]) attach(cards);
  for (const cards of [upcoming, retries, later]) attach(cards, ['save', 'dismiss']);
  attach(applied.filter((card) => !card.fromHistory), ['undo']);

  const sections = [];
  const push = (key, title, note, items, { compact = false, timeline = false, limit, dashboardOnly = false } = {}) => {
    if (items.length) sections.push({ key, title, note, items, compact, timeline, ...(dashboardOnly ? { dashboardOnly } : {}), ...(limit === undefined ? {} : { limit }) });
  };
  push('due', 'Due soon', 'Deadlines in the next 14 days, and anything you started but have not sent.', dueSoon);
  push('opened', 'Just opened', `Applications opened in the last ${OPENED_DAYS} days.`, opened);
  push('new', 'New for you', 'New to you, and it fits your age, nationality and school year. The AI can misread a date: check the page before you plan around it.', fresh);
  push('list', 'Open now', 'Still open, soonest deadline first. They stay until the deadline passes or you act on them.', yourList, { compact: true });
  push('again', 'Try again', 'You applied, or meant to. This is when each one comes back.', retries, { compact: true, timeline: true });
  push('upcoming', 'Opening next', 'You qualify. In the order they open; "~" means estimated from past years.', upcoming, { compact: true, timeline: true });
  push('later', 'When you are older', 'Too young for the coming edition, fine for a later one.', later, { compact: true });
  push('maybe', 'Maybe', 'Nothing rules you out, but the page does not say enough to be sure.', unsure, { compact: true, limit: profile.maxUnclear ?? 5 });
  push('applied', 'Sent', 'What you applied to, next step first.', applied, { compact: true });
  push('small', 'Smaller finds', 'Nothing here rules you out, but these are far from your interests, small, perhaps for local people only, or never mention school students.', smaller, { compact: true, dashboardOnly: true });

  // Only stated deadlines count: an estimate or an opening date is not "closes in N days".
  const urgentNames = dueSoon.filter((card) => card.next?.kind === 'deadline' && !card.next.approx && daysUntil(card.next.date, now) >= 0 && daysUntil(card.next.date, now) <= 14);
  const age = ageOn(profile, now);

  return {
    mode: 'personal',
    day: today,
    dateLabel: now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
    shortDate: now.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }),
    profileLine: [
      `Age ${age}`,
      profile.residence,
      profile.classOf ? `class of ${profile.classOf}` : null,
      profile.formats.includes('online') ? null : 'in person',
      profile.fees === 'fully-funded' ? 'fully funded only' : profile.fees === 'aid-covers-full' ? 'free or aid covers it all' : 'any cost',
    ]
      .filter(Boolean)
      .join(' · '),
    sections,
    changes,
    urgentNames: urgentNames.map((card) => ({ title: card.title, days: daysUntil(card.next.date, now), rank: card.tier ?? 9 })),
    openedNames: opened.map((card) => card.title),
    counts: {
      dueSoon: dueSoon.length,
      deadlines: urgentNames.length,
      toFinish: dueSoon.filter((card) => card.started).length,
      opened: opened.length,
      new: fresh.length,
      list: dueSoon.length + opened.length + fresh.length + yourList.length,
      upcoming: upcoming.length,
      again: retries.length,
      applied: applied.length,
      small: smaller.length,
      hidden: hidden.dismissed + hidden.snoozed,
      hiddenDetail: hidden,
      forYou: pool.listed.length,
      fullyFundedOpen: open.length,
      dropped,
      ...stats,
    },
    empty: sections.every((section) => section.dashboardOnly),
  };
}

/* ------------------------------------------------------------------------ */
/* Rendering                                                                */
/* ------------------------------------------------------------------------ */

const SHORT_NAMES = { 'Yale Young Global Scholars': 'YYGS', 'Yale Young Global Scholars (YYGS)': 'YYGS' };

function shortName(title) {
  if (SHORT_NAMES[title]) return SHORT_NAMES[title];
  const clean = title.replace(/\s*\([^)]*\)\s*$/, '').replace(/\s+20\d\d(?:\/\d{2,4})?\b.*$/, '').trim() || title;
  if (clean.length <= 42) return clean;
  const cut = clean.slice(0, 42);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 24)).replace(/[\s,:;–-]+$/, '')}…`;
}

export function personalSubject(digest) {
  const parts = [];
  // Two that close on the same day: the renowned program names the email, not the online quiz.
  const soonest = [...digest.urgentNames].sort((a, b) => a.days - b.days || (a.rank ?? 9) - (b.rank ?? 9))[0];
  if (soonest) {
    const name = shortName(soonest.title);
    parts.push(soonest.days <= 0 ? `${name} closes today` : `${name} closes in ${soonest.days} day${soonest.days === 1 ? '' : 's'}`);
  }
  const [firstOpened, ...moreOpened] = digest.openedNames ?? [];
  if (firstOpened) parts.push(`${shortName(firstOpened)}${moreOpened.length ? ` and ${moreOpened.length} more` : ''} just opened`);
  if (digest.counts.new) parts.push(`${digest.counts.new} new for you`);
  if (parts.length < 3) parts.push(`${digest.counts.list} open`);
  parts.push(digest.shortDate);
  return `Scholarship Watcher · ${parts.join(' · ')}`;
}

function droppedLine(counts) {
  const entries = Object.entries(counts.dropped ?? {}).filter(([, value]) => value > 0).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return '';
  return `Filtered out for you: ${entries.map(([key, value]) => `${value} ${DROP_LABEL[key] ?? key}`).join(', ')}.`;
}

function funnelLine(counts) {
  const parts = [];
  if (counts.sourceCount) parts.push(`${counts.sourceCount} sources`);
  if (counts.scanned !== undefined) parts.push(`${counts.scanned} posts scanned`);
  if (counts.catalogChecked) parts.push(`${counts.catalogChecked} official pages re-checked`);
  if (counts.waiting) parts.push(`${counts.waiting} posts waiting for tomorrow's AI review`);
  if (counts.small) parts.push(`${counts.small} smaller finds are only on your dashboard`);
  if (counts.hidden) parts.push(`${counts.hidden} hidden by you`);
  if (counts.sourceErrors) parts.push(`${counts.sourceErrors} source(s) failed today`);
  if (counts.silentSources?.length) parts.push(`silent for a week: ${counts.silentSources.slice(0, 4).join(', ')}${counts.silentSources.length > 4 ? ` and ${counts.silentSources.length - 4} more` : ''}`);
  return parts.join(' · ');
}

function pills(card) {
  return [card.started ? (card.flag ? 'CHECK' : 'NOT SENT') : null, card.isNew && card.state !== 'applied' && !card.started ? 'NEW' : null, card.saved ? 'SAVED' : null].filter(Boolean);
}

/** Facts under a row, in reading order. Compact rows keep only what changes a decision. */
function facts(card, compact) {
  const rows = [
    ['Next step', card.step],
    ['Last time', card.past],
    ['You get', compact ? null : card.reward],
    ['When', card.when],
    ['Cost', card.cost],
    ['You qualify', compact ? null : card.why, 'why'],
    ['Check', card.questions, 'check'],
    ['Note', compact ? null : card.note],
    ['Polish uni', compact ? null : card.bonus],
  ];
  return rows.filter(([, value]) => value);
}

function textCard(card, compact) {
  const tags = pills(card);
  const lines = [`• ${card.badge.short ? `${card.badge.short} — ` : ''}${card.title}${tags.length ? `  [${tags.join(' · ')}]` : ''}`];
  if (card.tldr) lines.push(`  ${card.tldr}`);
  lines.push(`  ${card.badge.text}`);
  for (const [label, value] of facts(card, compact)) lines.push(`  ${label}: ${value}`);
  if (card.actionUrl ?? card.url) lines.push(`  ${card.actionUrl ?? card.url}`);
  if (!compact && card.actions?.length) lines.push(`  ${card.actions.map((action) => `${action.label}: ${action.url}`).join('\n  ')}`);
  return lines.join('\n');
}

export function personalText(digest) {
  const { counts } = digest;
  const out = [];
  out.push(`SCHOLARSHIP WATCHER — ${digest.dateLabel}`);
  out.push(`For you: ${digest.profileLine}`);
  out.push(`${counts.deadlines} due soon · ${counts.opened ?? 0} just opened · ${counts.new} new · ${counts.list} open · ${counts.upcoming} opening next`);
  out.push(funnelLine(counts));
  const dropped = droppedLine(counts);
  if (dropped) out.push(dropped);
  out.push('');
  for (const change of digest.changes ?? []) out.push(`! ${change}`);
  if (digest.changes?.length) out.push('');
  if (digest.empty) out.push('Nothing you qualify for today. The watcher ran and checked every source.');
  // Only the sections with their own cap ("Maybe") are cut here.
  for (const section of limitSections(digest.sections, {})) {
    out.push(section.title.toUpperCase());
    out.push(section.note);
    out.push('');
    let month = null;
    for (const card of section.items) {
      if (section.timeline && card.month !== month) {
        month = card.month;
        out.push(`${month}`);
      }
      out.push(textCard(card, section.compact), '');
    }
    if (section.more) out.push(`${section.more} more on your dashboard (npm run dashboard).`, '');
  }
  out.push('—');
  out.push('Apply only on the official host domain. Funding, deadlines and eligibility change: confirm on the official page.');
  out.push('Generated locally by scholarship-watcher.');
  return out.join('\n');
}

/* Email colours: solid equivalents of the dashboard's tokens (email clients handle rgba poorly). */
const FONT = "Satoshi,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const C = {
  page: '#fcfcfc',
  ink: '#1a1a1a',
  soft: '#555650',
  muted: '#6e6f68',
  line: '#e3e3e0',
  lineStrong: '#bdbdb9',
  teal: '#3ec6b8',
  tealInk: '#0a7a6f',
  amber: '#ffb224',
  amberInk: '#8a5300',
  red: '#d93036',
  onDarkMuted: '#b3b3b3',
  onDarkLine: '#3a3a3a',
};
const BADGE = {
  urgent: `background:${C.red};color:#fff;`,
  soon: `background:${C.amber};color:${C.ink};`,
  open: `background:${C.teal};color:${C.ink};`,
  neutral: `background:#ebebeb;color:${C.ink};`,
};
const TAG = {
  NEW: ['New', `background:${C.teal};color:${C.ink};`],
  SAVED: ['Saved', `background:${C.ink};color:#fff;`],
  CHECK: ['Check it was sent', `background:${C.amber};color:${C.ink};`],
  'NOT SENT': ['Not sent yet', `background:${C.red};color:#fff;`],
};
const FACT_COLOR = { why: C.tealInk, check: C.amberInk };

function tagsHtml(card) {
  return pills(card)
    .map((tag) => `<span style="display:inline-block;font-size:12px;font-weight:500;line-height:1.3;border-radius:4px;padding:2px 7px;margin-right:6px;${TAG[tag][1]}">${TAG[tag][0]}</span>`)
    .join('');
}

function buttonHtml(href, label, primary = false) {
  const style = primary ? `background:${C.ink};color:#fff;border:1px solid ${C.ink};` : `color:${C.ink};border:1px solid ${C.lineStrong};`;
  return `<a href="${escapeHtml(href)}" style="display:inline-block;font-size:14px;font-weight:500;line-height:1;text-decoration:none;border-radius:4px;padding:11px 14px;margin:0 6px 6px 0;white-space:nowrap;${style}">${escapeHtml(label)}</a>`;
}

/** Full card: what to act on this week. */
function htmlCard(card) {
  const tags = tagsHtml(card);
  const rows = facts(card, false)
    .map(
      ([label, value, tone]) =>
        `<tr><td class="fl" valign="top" width="96" style="padding:3px 12px 3px 0;color:${C.muted};">${escapeHtml(label)}</td><td valign="top" style="padding:3px 0;color:${FACT_COLOR[tone] ?? C.soft};">${escapeHtml(value)}</td></tr>`,
    )
    .join('');
  const link = card.actionUrl ?? card.url;
  const buttons = [link ? buttonHtml(link, card.started ? (card.flag ? 'Check it' : 'Finish it') : String(card.actionLabel ?? 'Open'), true) : '', ...(card.actions ?? []).map((action) => buttonHtml(action.url, action.label))].join('');
  return `
  <tr><td colspan="2" style="padding:26px 0;border-bottom:1px solid ${C.line};font-size:14px;line-height:1.45;">
    <span style="display:inline-block;font-size:13px;font-weight:500;line-height:1.35;border-radius:4px;padding:5px 9px;margin:0 8px 10px 0;${BADGE[card.badge.tone] ?? BADGE.neutral}">${escapeHtml(card.badge.text)}</span>${tags}
    <div><a href="${escapeHtml(card.url ?? '#')}" style="font-size:19px;line-height:1.25;font-weight:500;letter-spacing:-0.2px;color:${C.ink};text-decoration:none;">${escapeHtml(card.title)}</a></div>
    ${card.tldr ? `<div style="font-size:16px;line-height:1.4;color:${C.ink};margin-top:6px;">${escapeHtml(card.tldr)}</div>` : ''}
    ${card.meta ? `<div style="color:${C.muted};margin-top:4px;">${escapeHtml([card.meta, card.tierLabel].filter(Boolean).join(' · '))}</div>` : ''}
    ${rows ? `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin-top:12px;font-size:14px;line-height:1.45;">${rows}</table>` : ''}
    <div style="margin-top:14px;">${buttons}</div>
  </td></tr>`;
}

/** Compact row: date on the left, one sentence on the right. */
function htmlRow(card) {
  const small = [card.kindLabel, card.place, card.when, card.cost, card.laterYear ? `for ${card.laterYear}` : null].filter(Boolean).join(' · ');
  const tone = card.next?.kind !== 'opens' && ['urgent', 'soon'].includes(card.badge.tone) ? `color:${card.badge.tone === 'urgent' ? C.red : C.amberInk};` : `color:${C.ink};`;
  const label = !card.badge.short ? card.badge.text : ({ opens: 'opens', opened: 'opened', step: 'next step', passed: 'passed' }[card.next?.kind] ?? 'due');
  const links = (card.actions ?? []).map((action) => `<a href="${escapeHtml(action.url)}" style="color:${C.muted};">${escapeHtml(action.label)}</a>`).join(' &nbsp; ');
  const extra = [card.next?.kind === 'passed' || card.next?.kind === 'opened' ? `${card.badge.text.replace(/[?.]$/, '')}${card.next.kind === 'passed' ? '?' : '.'}` : null, card.past, card.step ? `Next: ${card.step}` : null].filter(Boolean).join(' ');
  const notes = [extra, card.questions ? `Check: ${card.questions}` : null]
    .filter(Boolean)
    .map((line) => `<div style="color:${C.amberInk};">${escapeHtml(line)}</div>`)
    .join('');
  return `
  <tr><td class="d" valign="top" width="96" style="padding:14px 12px 14px 0;border-bottom:1px solid ${C.line};font-size:14px;line-height:1.35;font-weight:500;${tone}">${escapeHtml(card.badge.short)}<div style="font-size:12px;font-weight:400;color:${C.muted};">${escapeHtml(label)}</div></td>
  <td valign="top" style="padding:14px 0;border-bottom:1px solid ${C.line};font-size:14px;line-height:1.4;color:${C.soft};">${tagsHtml(card)}<a href="${escapeHtml(card.actionUrl ?? card.url ?? '#')}" style="font-size:16px;font-weight:500;color:${C.ink};text-decoration:none;">${escapeHtml(card.title)}</a>
    ${card.tldr ? `<div>${escapeHtml(card.tldr)}</div>` : ''}${notes}<div style="font-size:13px;color:${C.muted};">${escapeHtml(small)}${links ? `${small ? ' &nbsp; ' : ''}${links}` : ''}</div></td></tr>`;
}

function monthRow(month) {
  return `<tr><td colspan="2" style="padding:22px 0 6px;font-size:13px;font-weight:700;color:${C.ink};border-bottom:1px solid ${C.lineStrong};">${escapeHtml(month)}</td></tr>`;
}

function stat(value, label, hot = false, first = false) {
  return `<td class="st" valign="top" width="25%" style="padding:18px ${first ? '12px 22px 0' : '12px 22px 14px'};${first ? '' : `border-left:1px solid ${C.onDarkLine};`}">
          <div class="num" style="font-size:36px;font-weight:400;line-height:1;letter-spacing:-0.8px;color:${hot ? C.teal : '#fff'};">${value}</div>
          <div style="font-size:12px;line-height:1.3;color:${C.onDarkMuted};margin-top:8px;">${escapeHtml(label)}</div>
        </td>`;
}

function sectionHtml(section, fullRows) {
  let month = null;
  const body = section.items
    .map((card, index) => {
      // Full cards for the first few rows (a few more for what you started), compact after.
      if (!section.compact && (index < fullRows || (card.started && index < fullRows * 2))) return htmlCard(card);
      const head = section.timeline && card.month !== month ? monthRow(card.month) : '';
      month = card.month;
      return head + htmlRow(card);
    })
    .join('');
  const more = section.more
    ? `<tr><td colspan="2" style="padding:14px 0;font-size:14px;color:${C.muted};">${section.more} more on your dashboard.</td></tr>`
    : '';
  return `
      <tr><td style="padding:44px 0 0;">
        <div style="font-size:26px;font-weight:500;line-height:1.1;letter-spacing:-0.7px;color:${C.ink};">${escapeHtml(section.title)} <span style="color:${C.muted};font-weight:400;">${section.items.length + (section.more ?? 0)}</span></div>
        <div style="font-size:14px;line-height:1.45;color:${C.muted};margin-top:8px;padding-bottom:14px;border-bottom:1px solid ${C.ink};">${escapeHtml(section.note)}</div>
      </td></tr>
      <tr><td><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${body}${more}</table></td></tr>`;
}

/** Gmail hides everything past ~102 KB, so the email must stay under this. */
export const EMAIL_LIMIT = 96_000;
const ROOM = { due: 30, opened: 20, new: 14, list: 30, again: 14, upcoming: 40, later: 12, maybe: 5, applied: 14 };
const FULL = { due: 6, opened: 4, new: 4 };
/** Cut the least urgent rows first. */
const CUT_ORDER = ['later', 'upcoming', 'maybe', 'applied', 'again', 'list', 'new', 'opened', 'due'];
/**
 * What gives way, step by step, until the email fits: rows down to a floor, then
 * full cards, so that every part of the list keeps a few rows for as long as possible.
 */
const SQUEEZE = [
  { floor: { later: 3, upcoming: 6, maybe: 3, applied: 3, again: 4, list: 6, new: 8, opened: 4, due: Infinity } },
  { full: { due: 3, opened: 2, new: 2 } },
  { floor: { later: 1, upcoming: 3, maybe: 2, applied: 2, again: 2, list: 3, new: 4, opened: 3, due: 12 } },
  { full: {} },
  { floor: { later: 0, upcoming: 1, maybe: 1, applied: 1, again: 1, list: 1, new: 2, opened: 1, due: 6 } },
  { floor: {} },
];

/** Keep the best `room` rows of each section, in the order they were in. Cards without a rank keep the calendar. */
export function limitSections(sections, room) {
  return sections.filter((section) => !section.dashboardOnly).map((section) => {
    const keep = Math.max(0, Math.min(room[section.key] ?? Infinity, section.limit ?? Infinity));
    if (section.items.length <= keep) return section;
    const best = new Set(
      section.items
        .map((card, index) => [card, index])
        .sort(([a, i], [b, j]) => (a.rank ?? 0) - (b.rank ?? 0) || i - j)
        .slice(0, keep)
        .map(([card]) => card),
    );
    return { ...section, items: section.items.filter((card) => best.has(card)), more: section.items.length - keep };
  });
}

/** Trim the email until it fits. The dashboard always has everything. */
function fitEmail(digest, limit) {
  const room = { ...ROOM };
  let full = FULL;
  const render = () => {
    const sections = limitSections(digest.sections, room);
    return { sections, html: renderPersonalHtml({ ...digest, sections }, full) };
  };
  let out = render();
  for (const step of SQUEEZE) {
    if (step.full) {
      if (Buffer.byteLength(out.html) <= limit) break;
      full = step.full;
      out = render();
      continue;
    }
    while (Buffer.byteLength(out.html) > limit) {
      const sizes = Object.fromEntries(out.sections.map((section) => [section.key, section.items.length]));
      const target = CUT_ORDER.find((key) => (sizes[key] ?? 0) > (step.floor[key] ?? 0));
      if (!target) break;
      room[target] = sizes[target] - 1;
      out = render();
    }
  }
  return out;
}

/** The email, and the keys of the rows that really are in it: only those count as shown to you. */
export function renderPersonal(digest, { limit = EMAIL_LIMIT } = {}) {
  const { html, sections } = fitEmail(digest, limit);
  const shownKeys = sections.filter((section) => section.key !== 'applied').flatMap((section) => section.items.map((card) => card.key));
  return { html, text: personalText(digest), shownKeys };
}

export function personalHtml(digest, { limit = EMAIL_LIMIT } = {}) {
  return fitEmail(digest, limit).html;
}

/** The big line at the top: the most pressing thing first. */
function headlineFor(counts) {
  const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
  if (counts.deadlines) return `${plural(counts.deadlines, 'deadline')} in the next two weeks`;
  if (counts.toFinish) return `${plural(counts.toFinish, 'application')} to finish`;
  if (counts.opened) return `${counts.opened} just opened`;
  if (counts.new) return `${counts.new} new for you`;
  return 'Your list, checked again';
}

function renderPersonalHtml(digest, full) {
  const { counts } = digest;
  const headline = headlineFor(counts);
  const sections = digest.sections.map((section) => sectionHtml(section, full[section.key] ?? 0)).join('');
  const changes = (digest.changes ?? []).length
    ? `<tr><td style="padding:28px 0 0;"><div style="font-size:14px;line-height:1.55;color:${C.ink};background:${C.amber};border-radius:4px;padding:14px 16px;"><strong style="font-weight:700;">Changed on official pages</strong><br>${digest.changes.slice(0, 12).map((change) => escapeHtml(truncate(change, 200))).join('<br>')}</div></td></tr>`
    : '';
  const empty = digest.empty
    ? `<tr><td style="padding:48px 0 8px;font-size:18px;line-height:1.5;color:${C.muted};">Nothing you qualify for today. The watcher ran and checked every source.</td></tr>`
    : '';
  const dropped = droppedLine(counts);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>Scholarship Watcher · ${escapeHtml(digest.dateLabel)}</title>
<link href="https://api.fontshare.com/v2/css?f[]=satoshi@400,500,700&amp;display=swap" rel="stylesheet">
<style>
  @media (max-width: 600px) {
    .px { padding-left: 20px !important; padding-right: 20px !important; }
    .h1 { font-size: 32px !important; letter-spacing: -1px !important; }
    .num { font-size: 28px !important; }
    .st { padding-left: 10px !important; padding-right: 4px !important; }
    .st:first-child { padding-left: 0 !important; }
    .fl { width: 84px !important; }
    .d { width: 78px !important; }
  }
</style>
</head>
<body style="margin:0;padding:0;background:${C.page};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.page};font-family:${FONT};">
  <tr><td align="center" style="background:${C.ink};">
    <table role="presentation" width="640" cellpadding="0" cellspacing="0" style="width:100%;max-width:640px;font-family:${FONT};">
      <tr><td class="px" style="padding:28px 32px 0;font-size:16px;font-weight:700;letter-spacing:-0.4px;color:#fff;">Scholarship Watcher</td></tr>
      <tr><td class="px" style="padding:36px 32px 0;">
        <div style="font-size:14px;font-weight:500;color:${C.onDarkMuted};">${escapeHtml(digest.dateLabel)}</div>
        <div class="h1" style="font-size:42px;font-weight:500;line-height:1.05;letter-spacing:-1.4px;color:#fff;margin-top:12px;">${escapeHtml(headline)}</div>
        <div style="font-size:14px;line-height:1.45;color:${C.onDarkMuted};margin-top:14px;">${escapeHtml(digest.profileLine)}</div>
      </td></tr>
      <tr><td class="px" style="padding:28px 32px 0;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid ${C.onDarkLine};font-family:${FONT};"><tr>
        ${stat(counts.deadlines, 'Due soon', counts.deadlines > 0, true)}${stat((counts.opened ?? 0) + counts.new, 'New or just opened', (counts.opened ?? 0) + counts.new > 0)}${stat(counts.list, 'Open for you')}${stat(counts.upcoming, 'Opening next')}
        </tr></table>
      </td></tr>
      <tr><td style="height:16px;line-height:16px;font-size:0;">&nbsp;</td></tr>
    </table>
  </td></tr>
  <tr><td align="center">
    <table role="presentation" width="640" cellpadding="0" cellspacing="0" style="width:100%;max-width:640px;font-family:${FONT};">
      <tr><td class="px" style="padding:20px 32px 0;font-size:13px;line-height:1.55;color:${C.muted};">${escapeHtml(funnelLine(counts))}${dropped ? `<br>${escapeHtml(dropped)}` : ''}</td></tr>
      <tr><td class="px" style="padding:0 32px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-family:${FONT};">
          ${changes}
          ${sections}
          ${empty}
          <tr><td style="padding:44px 0 40px;font-size:13px;line-height:1.6;color:${C.muted};">
            <div style="font-weight:700;color:${C.ink};margin-bottom:4px;">How this list works</div>
            Everything here fits your profile and is in date order. Rows stay until the deadline passes or you press Save, Applied, Later (7 days) or Not for me. Each press asks you to confirm.<br>
            Apply only on the official host domain. Funding, deadlines and eligibility change, so confirm on the official page.<br><br>
            Generated locally by <a href="https://github.com/Concorde002/scholarship-watcher" style="color:${C.ink};">scholarship-watcher</a>.
          </td></tr>
        </table>
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
}
