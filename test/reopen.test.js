import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkCatalogPages, checkIntervalDays, cycleStatus, evaluateCatalog, evaluateProgram, normalizeEntry, pageChange } from '../src/catalog.js';
import { evaluateHistory, historyHotIds, loadHistory, normalizeHistory } from '../src/history.js';
import { EMAIL_LIMIT, dateBadge, personalHtml, personalSubject, personalText, preparePersonalDigest } from '../src/personal-digest.js';
import { normalizeProfile } from '../src/profile.js';
import { sourceHealth } from '../src/source-health.js';

const NOW = new Date('2026-12-26T12:00:00');
const PROFILE = normalizeProfile({
  birthDate: '2010-04-12',
  citizenship: ['PL'],
  residence: 'PL',
  classOf: 2029,
  educationLevel: 'high-school',
  interests: ['physics'],
  formats: ['in-person', 'hybrid'],
  fees: 'aid-covers-full',
  paidMinTier: 2,
});
const program = (id, cycle = {}, extra = {}) =>
  normalizeEntry({
    id, name: `Program ${id}`, tldr: `One line about ${id}.`, url: `https://example.org/${id}`, kind: 'camp', status: 'active', tier: 2, format: 'in-person', confidence: 0.9,
    eligibility: { minAge: 15, maxAge: 19, citizenship: 'any' }, cost: { model: 'fully-funded', travelCovered: true }, cycle, ...extra,
  });

test('opening dates: stated beats estimated, and the next date is the one to act on', () => {
  const stated = cycleStatus(program('a', { opensOn: '2027-01-04', opensConfirmed: true, deadline: '2027-02-20', deadlineConfirmed: true }), null, NOW);
  assert.equal(stated.status, 'opening');
  assert.deepEqual(stated.next, { date: '2027-01-04', kind: 'opens', approx: false });
  const estimated = cycleStatus(program('b', { opensMonth: 9, deadlineMonth: 11 }), null, NOW);
  assert.equal(estimated.next.date, '2027-09-01');
  assert.equal(estimated.next.approx, true);
  const open = cycleStatus(program('c', { opensOn: '2026-12-01', opensConfirmed: true, deadline: '2027-01-18', deadlineConfirmed: true }), null, NOW);
  assert.equal(open.status, 'open');
  assert.deepEqual(open.next, { date: '2027-01-18', kind: 'deadline', approx: false });
});

test('a passed deadline rolls to the next year, unless the page says open again', () => {
  const entry = program('d', { opensMonth: 5, deadline: '2026-06-30', deadlineConfirmed: true });
  const closed = cycleStatus(entry, null, NOW);
  assert.equal(closed.status, 'closed');
  assert.equal(closed.next.date, '2027-05-01');
  const again = cycleStatus(entry, { signal: 'open', openedAt: '2026-12-25T10:00:00Z' }, NOW);
  assert.equal(again.status, 'open');
  assert.equal(again.openedOn, '2026-12-25');
});

test('a page still saying "open" after its deadline is stale, not reopened', () => {
  const entry = program('stale', { opensMonth: 10, deadline: '2026-11-13', deadlineConfirmed: true });
  assert.equal(cycleStatus(entry, { signal: 'open' }, NOW).status, 'closed');
  const again = cycleStatus(entry, { signal: 'open', openedAt: '2026-12-20T10:00:00Z' }, NOW);
  assert.equal(again.status, 'open');
  assert.equal(again.next, null, 'last year\'s date is not shown as a deadline');
});

test('too young now: the date shown is the first one you can use', () => {
  const senior = program('senior', { opensOn: '2026-11-01', opensConfirmed: true, deadline: '2027-02-10', deadlineConfirmed: true, programDates: '20 June - 1 August 2027' }, { eligibility: { minAge: 17, maxAge: 19, citizenship: 'any' } });
  const [result] = evaluateCatalog([senior], { ...PROFILE, birthDate: '2010-09-15' }, { now: NOW });
  assert.equal(result.verdict, 'later');
  assert.equal(result.laterYear, 2028);
  assert.deepEqual(result.cycle.next, { date: '2027-11-01', kind: 'opens', approx: true });
});

test('a bare "Apply now" button does not make a program open', () => {
  assert.notEqual(cycleStatus(program('e', { opensMonth: 9 }), { signal: 'weak-open' }, NOW).status, 'open');
});

test('pages are read daily near their window, rarely when it is far away', () => {
  assert.ok(checkIntervalDays(program('f', { opensOn: '2027-01-10', opensConfirmed: true }), null, NOW) < 1);
  assert.ok(checkIntervalDays(program('g', { deadline: '2027-01-08', deadlineConfirmed: true }), { signal: 'open' }, NOW) < 1);
  assert.ok(checkIntervalDays(program('h', { opensMonth: 10, deadlineMonth: 11 }), null, NOW) >= 7);
  assert.ok(checkIntervalDays(program('h', { opensMonth: 10 }), null, NOW, { hot: new Set(['h']) }) < 1);
});

test('only real transitions count as reopened', () => {
  const closed = { checkedAt: '2026-12-25T00:00:00Z', signal: 'closed', year: 2026 };
  assert.equal(pageChange(undefined, { signal: 'open' }, NOW), null, 'first reading is not news');
  assert.equal(pageChange(closed, { signal: 'open', year: 2027 }, NOW), 'opened');
  assert.equal(pageChange({ ...closed, signal: 'open' }, { signal: 'open', year: 2026 }, NOW), null);
  assert.equal(pageChange(closed, { signal: 'closed', year: 2027 }, NOW), 'new-year');
  assert.equal(pageChange(closed, { signal: 'closed', deadline: '2027-03-01' }, NOW), 'deadline-out');
});

test('the page check reports a reopening end to end', async () => {
  const entry = program('zz-test-reopen');
  const result = await checkCatalogPages([entry], {
    fetchPageText: async () => 'Applications for 2027 are now open. Application deadline: 12 March 2027.',
    now: NOW, save: false, logger: { log() {} }, force: true,
  });
  const live = result.state['zz-test-reopen'];
  assert.equal(live.signal, 'open');
  assert.equal(live.deadline, '2027-03-12');
  assert.equal(result.changes.length, 0, 'first reading');
});

test('a failed page keeps the last good reading', async () => {
  const result = await checkCatalogPages([program('zz-test-down')], { fetchPageText: async () => { throw new Error('HTTP 403'); }, now: NOW, save: false, logger: { log() {} }, force: true });
  assert.equal(result.state['zz-test-down'].ok, false);
  assert.equal(result.state['zz-test-down'].failures, 1);
});

const CATALOG = [
  program('later-deadline', { deadline: '2027-03-01', deadlineConfirmed: true, opensMonth: 11 }),
  program('soon-deadline', { deadline: '2027-01-30', deadlineConfirmed: true, opensMonth: 11 }),
  program('opens-may', { opensMonth: 5, deadlineMonth: 6 }),
  program('opens-feb', { opensMonth: 2, deadlineMonth: 3 }),
  program('tried', { opensMonth: 4, deadlineMonth: 5 }),
  program('draft', { deadline: '2027-03-09', deadlineConfirmed: true, opensMonth: 10 }),
  program('sent', { deadline: '2027-01-06', deadlineConfirmed: true, opensMonth: 10 }),
];
const HISTORY = [
  { id: 'h1', programId: 'tried', name: 'Program tried', status: 'no', when: '2026', result: 'reached the final', again: true },
  { id: 'h2', programId: 'draft', name: 'Program draft', status: 'todo', nextDate: '2027-01-09', nextStep: 'Send the form' },
  { id: 'h3', programId: 'sent', name: 'Program sent', status: 'waiting', nextDate: '2027-01-10', nextStep: 'Stage II' },
  { id: 'h4', name: 'Local contest', status: 'missed', again: true, opensOn: '2026-10-01', when: '2026', result: 'deadline passed' },
  { id: 'h5', name: 'Old thing', status: 'no', again: false },
].map(normalizeHistory);

function digestFor(options = {}) {
  const evaluated = evaluateCatalog(CATALOG, PROFILE, { now: NOW, state: options.state });
  return preparePersonalDigest({ now: NOW, profile: PROFILE, catalog: evaluated, history: evaluateHistory(HISTORY, evaluated, { now: NOW }), decisions: { items: {}, shown: {} }, links: false, ...options.args });
}
const keys = (digest) => Object.fromEntries(digest.sections.map((section) => [section.key, section.items.map((card) => card.key)]));

test('every section is in date order and your history shapes it', () => {
  const sections = keys(digestFor());
  assert.deepEqual(sections.due, ['p:draft'], 'an unsent application stays on top');
  assert.deepEqual(sections.new, ['p:soon-deadline', 'p:later-deadline']);
  assert.deepEqual(sections.upcoming, ['p:opens-feb', 'p:opens-may']);
  assert.deepEqual(sections.again, ['h:h4', 'p:tried'], 'h4 opened in October and may still be running');
  assert.deepEqual(sections.applied, ['h:h3']);
  assert.ok(!JSON.stringify(sections).includes('p:sent'), 'not offered again once sent');
});

test('a reopened program leads the subject and gets its own section', () => {
  const digest = digestFor({ state: { 'opens-may': { signal: 'open', openedAt: '2026-12-25T21:00:00Z', checkedAt: '2026-12-26T21:00:00Z' } } });
  assert.deepEqual(keys(digest).opened, ['p:opens-may']);
  assert.match(personalSubject(digest), /Program opens-may just opened/);
});

test('rows carry the one-line summary and what happened last time', () => {
  const digest = digestFor();
  const html = personalHtml(digest);
  assert.match(html, /One line about soon-deadline\./);
  assert.match(html, /2026: reached the final/);
  assert.match(personalText(digest), /TRY AGAIN/);
});

test('the email never grows past what Gmail shows', () => {
  const many = Array.from({ length: 220 }, (_, index) => program(`m${index}`, index % 2 ? { opensMonth: (index % 12) + 1, deadlineMonth: ((index + 1) % 12) + 1 } : { deadline: `2027-0${(index % 8) + 2}-15`, deadlineConfirmed: true, opensMonth: 1 }));
  const evaluated = evaluateCatalog(many, PROFILE, { now: NOW });
  const digest = preparePersonalDigest({ now: NOW, profile: PROFILE, catalog: evaluated, decisions: { items: {}, shown: {} }, links: { baseUrl: 'https://watch.example.dev', secret: 's' } });
  const html = personalHtml(digest);
  assert.ok(Buffer.byteLength(html) <= EMAIL_LIMIT, `${Buffer.byteLength(html)} bytes`);
  assert.match(html, /more on your dashboard/);
});

test('date badges say how sure they are', () => {
  assert.equal(dateBadge({ date: '2027-01-02', kind: 'deadline', approx: false }, { now: NOW }).tone, 'urgent');
  assert.equal(dateBadge({ date: '2027-05-01', kind: 'opens', approx: true }, { now: NOW }).text, 'Opens around May 2027');
  assert.equal(dateBadge(null, { now: NOW, fallback: 'Date not out yet' }).text, 'Date not out yet');
});

test('history file: missing is fine, broken is reported, hot programs are listed', () => {
  assert.deepEqual(loadHistory({ file: '/nonexistent/applications.json' }), []);
  const file = join(mkdtempSync(join(tmpdir(), 'watcher-')), 'applications.json');
  writeFileSync(file, '{ broken');
  let warned = '';
  assert.deepEqual(loadHistory({ file, warn: (text) => (warned = text) }), []);
  assert.match(warned, /could not be read/);
  assert.deepEqual(historyHotIds(HISTORY, CATALOG).sort(), ['draft', 'sent', 'tried']);
});

test('a source that goes quiet for a week is named', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'watcher-')), 'health.json');
  const quiet = [{ source: { id: 'x', name: 'Feed X' }, items: [], error: 'HTTP 500' }, { source: { id: 'y', name: 'Feed Y' }, items: [{}], error: null }];
  assert.deepEqual(sourceHealth(quiet, { now: new Date('2026-12-10T12:00:00'), file }).silent, []);
  assert.deepEqual(sourceHealth(quiet, { now: NOW, file }).silent, ['Feed X']);
});

test('birth-date windows beat ages and move along with the edition', () => {
  const profile = normalizeProfile({ birthDate: '2009-08-20', citizenship: ['PL'], residence: 'PL', classOf: 2028 });
  const camp = (born, cycle = {}) =>
    normalizeEntry({ id: 'x', name: 'Camp', kind: 'camp', tier: 1, confidence: 0.9, format: 'in-person', cost: { model: 'free' }, eligibility: { minAge: 17, maxAge: 20, born, gradeRule: 'High school', citizenship: 'any', residence: 'any' }, cycle: { deadline: '2026-03-01', deadlineConfirmed: true, programDates: '10 to 20 August 2026', ...cycle } });
  const now = new Date('2025-12-27T10:00:00');
  // Turns 17 during 2026, on the last day: allowed by the rule, not by a plain age check.
  assert.equal(evaluateProgram(camp({ from: '2006-01-01', to: '2009-12-31', year: 2026 }), profile, { now }).verdict, 'eligible');
  assert.equal(evaluateProgram(camp(undefined), profile, { now }).verdict, 'later');
  // Must not turn 17 before the last day.
  const strict = evaluateProgram(camp({ from: '2009-08-26', to: '2011-06-26', year: 2026 }), profile, { now });
  assert.equal(strict.verdict, 'ineligible');
  assert.match(strict.checks.age.text, /Too old for the 2026 edition/);
  // Too young now, fits the next edition.
  assert.equal(evaluateProgram(camp({ from: '2007-01-01', to: '2008-12-31', year: 2026 }), profile, { now }).verdict, 'later');
});
