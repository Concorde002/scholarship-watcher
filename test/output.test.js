import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { evaluateCatalog, normalizeEntry } from '../src/catalog.js';
import { decide, markShown, stateOf, syncCloudDecisions } from '../src/decisions.js';
import { evaluateHistory, normalizeHistory } from '../src/history.js';
import { EMAIL_LIMIT, personalHtml, personalSubject, personalText, preparePersonalDigest, renderPersonal } from '../src/personal-digest.js';
import { normalizeProfile } from '../src/profile.js';
import { HOSTED_MAX, hostedItems } from '../src/store.js';
import { escapeHtml } from '../src/util.js';

const NOW = new Date('2026-12-27T12:00:00');
const at = (day) => new Date(`${day}T12:00:00`);
const PROFILE = normalizeProfile({ birthDate: '2009-08-20', citizenship: ['PL'], residence: 'PL', classOf: 2028 });
const LINKS = { baseUrl: 'https://watch.example.test', secret: 's' };

const program = (id, cycle = {}, extra = {}) =>
  normalizeEntry({
    id, name: `Program ${id}`, tldr: `One line about ${id}.`, url: `https://example.org/${id}`, kind: 'camp', status: 'active', tier: 2, format: 'in-person', confidence: 0.9,
    eligibility: { minAge: 15, maxAge: 19, citizenship: 'any' }, cost: { model: 'fully-funded', travelCovered: true }, cycle, ...extra,
  });
const openNow = { opensOn: '2026-12-01', opensConfirmed: true, deadline: '2027-03-01', deadlineConfirmed: true };
const dueIn = (day) => ({ opensOn: '2026-12-01', opensConfirmed: true, deadline: day, deadlineConfirmed: true });

function build({ now = NOW, programs = [], history = [], accepted = [], decisions = { items: {}, shown: {} }, profile = PROFILE, state, links = false, changes } = {}) {
  const catalog = evaluateCatalog(programs, profile, { now, state });
  return preparePersonalDigest({ now, profile, accepted, catalog, history: evaluateHistory(history.map(normalizeHistory), catalog, { now }), decisions, links, changes });
}
const keys = (digest) => Object.fromEntries(digest.sections.map((section) => [section.key, section.items.map((card) => card.key)]));
const card = (digest, key) => digest.sections.flatMap((section) => section.items).find((item) => item.key === key);

test('OUTPUT-1: an unsent application for a skipped, paused or discontinued program still gets a row', () => {
  const programs = [program('skipped', openNow), program('paused', openNow, { status: 'paused' }), program('gone', openNow, { status: 'discontinued' })];
  const digest = build({
    programs,
    profile: { ...PROFILE, skip: ['skipped'] },
    history: [
      { id: 'a', programId: 'skipped', name: 'Program skipped', status: 'todo' },
      { id: 'b', programId: 'paused', name: 'Program paused', status: 'todo', nextDate: '2027-01-02' },
      { id: 'c', name: 'Program gone', status: 'todo' },
    ],
  });
  assert.deepEqual(keys(digest).due.sort(), ['p:gone', 'p:paused', 'p:skipped']);
  assert.match(personalHtml(digest), /Program gone/);
});

test('OUTPUT-1: one broken row is left out and the email still goes out', (t) => {
  t.mock.method(console, 'warn', () => {});
  const catalog = evaluateCatalog([program('good', openNow), program('bad', openNow)], PROFILE, { now: NOW });
  delete catalog.find((result) => result.entry.id === 'bad').checks;
  const digest = preparePersonalDigest({ now: NOW, profile: PROFILE, catalog, links: false });
  assert.deepEqual(keys(digest).new, ['p:good']);
});

test('OUTPUT-2: mail:list refuses to send a personal digest', () => {
  const root = mkdtempSync(join(tmpdir(), 'watcher-mail-'));
  for (const name of ['src', 'scripts', 'package.json']) cpSync(resolve(name), join(root, name), { recursive: true });
  symlinkSync(resolve('node_modules'), join(root, 'node_modules'));
  mkdirSync(join(root, 'data', 'digests'), { recursive: true });
  mkdirSync(join(root, 'config'));
  // Nothing listens on port 1 and no mail settings exist, so nothing can be sent.
  const env = { PATH: process.env.PATH, CLOUD_URL: 'http://127.0.0.1:1', CLOUD_ADMIN_SECRET: 'test' };
  const run = () => spawnSync(process.execPath, [join(root, 'scripts', 'mail-subscribers.mjs'), '--dry-run'], { env, encoding: 'utf8' });
  const digest = (html) => writeFileSync(join(root, 'data', 'digests', '2026-12-27.html'), html);

  digest('<p>generic</p>');
  writeFileSync(join(root, 'config', 'profile.json'), '{ broken');
  assert.match(run().stderr, /Not sending: this digest is personal/);
  writeFileSync(join(root, 'config', 'profile.json'), JSON.stringify({ birthDate: '2009-08-20', citizenship: ['PL'] }));
  assert.equal(run().status, 1);
  assert.match(run().stderr, /Not sending/);
  execFileSync('rm', [join(root, 'config', 'profile.json')]);
  digest(personalHtml(build({ programs: [program('one', openNow)] })));
  assert.match(run().stderr, /Not sending/, 'a digest left over from a profile');
  digest('<p>generic</p>');
  assert.doesNotMatch(run().stderr, /Not sending/);
});

test('OUTPUT-3: only rows that are in the email count as shown', () => {
  const programs = Array.from({ length: 60 }, (_, index) => program(`n${index}`, openNow));
  const digest = build({ programs, links: LINKS });
  const { html, shownKeys, text } = renderPersonal(digest);
  assert.ok(shownKeys.length > 0 && shownKeys.length < 60);
  for (const key of shownKeys) assert.ok(html.includes(`>${card(digest, key).title}</a>`), key);
  const inHtml = digest.sections.flatMap((section) => section.items).filter((item) => html.includes(`>${item.title}</a>`));
  assert.equal(inHtml.length, shownKeys.length);
  assert.match(text, /NEW FOR YOU/);

  const decisions = markShown({ items: {}, shown: {} }, shownKeys, NOW);
  const next = build({ programs, decisions, now: at('2026-12-28') });
  assert.equal(keys(next).new.length, 60 - shownKeys.length, 'the rest are still new');
});

test('OUTPUT-4: Maybe says how much it left out, and an unclear program that opens is announced', () => {
  const unsure = (id, extra = {}, cycle = {}) => program(id, cycle, { confidence: 0.3, ...extra });
  const programs = [...Array.from({ length: 9 }, (_, i) => unsure(`u${i}`, {}, { opensMonth: 2, deadlineMonth: 3 })), unsure('flagship', { tier: 1 }, openNow)];
  const digest = build({ programs });
  assert.equal(keys(digest).maybe.length, 10, 'the dashboard gets all of them');
  const html = personalHtml(digest);
  assert.match(html, /5 more on your dashboard/);
  assert.match(html, /Program flagship/);
  assert.match(personalText(digest), /Program flagship[\s\S]*5 more on your dashboard/);
  assert.equal(renderPersonal(digest).shownKeys.length, 5);

  const opened = build({ programs, state: { u3: { signal: 'open', openedAt: '2026-12-27T08:00:00Z', checkedAt: '2026-12-27T08:00:00Z' } } });
  assert.deepEqual(keys(opened).opened, ['p:u3']);
});

test('OUTPUT-5 and 11: unsent applications stay after their date and say so', () => {
  const history = [
    { id: 'late', name: 'Late one', status: 'todo', nextDate: '2027-01-09' },
    { id: 'step', name: 'Step one', status: 'todo', nextDate: '2027-01-09', deadline: '2027-01-25' },
  ];
  const digest = build({ now: at('2027-01-20'), history });
  assert.equal(card(digest, 'h:late').overdue, true);
  assert.match(card(digest, 'h:late').badge.text, /Date passed on 9 Jan.*sent it, or missed it\?/);
  assert.equal(card(digest, 'h:step').overdue, false);
  assert.match(card(digest, 'h:step').badge.text, /Due 25 Jan/);
  assert.equal(digest.counts.deadlines, 1);
  assert.doesNotMatch(personalSubject(digest), /Late one/);
});

test('OUTPUT-5: what you marked Applied stays under Sent after its date', () => {
  const post = { id: 'post', title: 'Youth Science Camp 2027', summary: 'Fully funded camp for students aged 15-18 from all countries.', deadline: '2026-12-26', url: 'https://example.org/p' };
  const decisions = { items: {}, shown: {} };
  for (const [key, title] of [['post', post.title], ['h:late', 'Late one'], ['pruned', 'A post no longer stored']]) decide(decisions, key, 'applied', { title, at: at('2026-12-20') });
  const digest = build({ now: at('2027-01-20'), accepted: [post], decisions, history: [{ id: 'late', name: 'Late one', status: 'todo', nextDate: '2027-01-09' }] });
  assert.deepEqual(keys(digest).applied.sort(), ['h:late', 'post', 'pruned']);
  assert.equal(keys(digest).due, undefined);
});

test('OUTPUT-11: a contest that opened recently is not pushed to next year', () => {
  const history = [{ id: 'cup', name: 'Physics contest', status: 'no', again: true, opensOn: '2026-10-18' }];
  assert.equal(card(build({ history }), 'h:cup').badge.text, 'Opened around October 2026, check if still open');
  assert.equal(card(build({ history }), 'h:cup').isNew, false);
  assert.match(card(build({ history, now: at('2027-06-01') }), 'h:cup').badge.text, /Opens around October 2027/);
});

test('OUTPUT-6: estimates and opening dates are not "closes in N days"', () => {
  const programs = [program('guess', { opensOn: '2026-12-01', opensConfirmed: true, deadline: '2026-12-31' }), program('soon', { opensOn: '2027-01-01', opensConfirmed: true, deadline: '2027-02-01' })];
  const digest = build({ programs, history: [{ id: 'x', programId: 'soon', name: 'Program soon', status: 'todo' }] });
  assert.deepEqual(digest.urgentNames, []);
  assert.doesNotMatch(personalSubject(digest), /closes/);
  assert.equal(digest.counts.deadlines, 0);
  assert.match(personalHtml(digest), />1 application to finish</);
});

test('OUTPUT-7: an undo is not reversed by the older press on the hosted site', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ decisions: [{ item_key: 'k', action: 'dismiss', created_at: '2026-12-20T10:00:00Z' }] })));
  const decisions = { items: {}, shown: {} };
  const options = { baseUrl: 'https://watch.example.test', secret: 's' };
  await syncCloudDecisions(decisions, options);
  assert.equal(stateOf(decisions, 'k', NOW), 'dismissed');
  assert.equal(decide(decisions, 'k', 'undo', { at: at('2026-12-21') }), null);
  await syncCloudDecisions(decisions, options);
  assert.equal(stateOf(decisions, 'k', NOW), null);
});

const long = 'A fairly long sentence about what this program is and what it gives you, so the row has real weight.';
const heavy = (id, cycle, extra = {}) =>
  program(id, { programDates: '20 July - 10 August 2027', ...cycle }, { tldr: `${id}. ${long}`, host: 'Some International Institute', location: 'Heidelberg, Germany', reward: long, eligibility: { minAge: 15, maxAge: 19, citizenship: 'any', notes: long }, ...extra });

test('OUTPUT-8 and 12: under the limit with rows left in every part of the list', () => {
  const day = (n) => `${n < 4 ? '2026-12' : '2027-01'}-${String(n < 4 ? 28 + n : n - 3).padStart(2, '0')}`;
  const programs = [
    ...Array.from({ length: 40 }, (_, i) => heavy(`due${i}`, dueIn(day(i % 13)))),
    ...Array.from({ length: 60 }, (_, i) => heavy(`new${i}`, openNow)),
    ...Array.from({ length: 10 }, (_, i) => heavy(`opened${i}`, { ...openNow, opensOn: '2026-12-26' })),
    ...Array.from({ length: 30 }, (_, i) => heavy(`next${i}`, { opensMonth: 4, deadlineMonth: 5 })),
    ...Array.from({ length: 30 }, (_, i) => heavy(`list${i}`, openNow)),
    ...Array.from({ length: 10 }, (_, i) => heavy(`again${i}`, { opensMonth: 9 })),
  ];
  const history = Array.from({ length: 10 }, (_, i) => ({ id: `h${i}`, programId: `again${i}`, name: `Program again${i}`, status: 'no', again: true }));
  const shown = markShown({ items: {}, shown: {} }, Array.from({ length: 30 }, (_, i) => `p:list${i}`), at('2026-12-20'));
  const digest = build({ programs, history, decisions: shown, links: LINKS, changes: Array(20).fill('x'.repeat(3000)) });
  const { html, shownKeys } = renderPersonal(digest);
  assert.ok(Buffer.byteLength(html) <= EMAIL_LIMIT, `${Buffer.byteLength(html)} bytes`);
  for (const prefix of ['due', 'new', 'opened', 'list', 'next', 'again']) assert.ok(shownKeys.some((key) => key.startsWith(`p:${prefix}`)), prefix);
  const due = shownKeys.filter((key) => key.startsWith('p:due'));
  assert.ok(due.length >= 6, `${due.length} due rows`);
  assert.deepEqual(due, keys(digest).due.slice(0, due.length), 'the latest deadlines are cut first');
});

test('OUTPUT-8: the limit holds whatever the input', () => {
  const programs = Array.from({ length: 60 }, (_, i) => program(`big${i}`, dueIn('2027-01-03'), { tldr: 'y'.repeat(9000) }));
  const { html } = renderPersonal(build({ programs, links: LINKS }));
  assert.ok(Buffer.byteLength(html) <= EMAIL_LIMIT);
});

test('OUTPUT-9: compact rows say when it is and what is unclear', () => {
  const digest = build({ programs: [program('g', { programDates: '1 - 9 August 2027' }, { confidence: 0.6, eligibility: { minAge: 15, maxAge: 19, citizenship: 'any', gender: 'female' } })] });
  const { questions } = card(digest, 'p:g');
  assert.ok(questions);
  for (const out of [personalHtml(digest), personalText(digest)]) {
    assert.match(out, /1 - 9 August 2027/);
    assert.ok(out.includes(questions) || out.includes(escapeHtml(questions)));
  }
});

test('OUTPUT-10: a post is announced on the day it opens', () => {
  const post = { id: 'post', title: 'Youth Science Camp 2027', summary: 'Fully funded camp for students aged 15-18 from all countries.', opensOn: '2026-12-27', deadline: '2027-02-20', url: 'https://example.org/p' };
  const before = build({ now: at('2026-12-26'), accepted: [post] });
  assert.deepEqual(keys(before).upcoming, ['post']);
  const decisions = markShown({ items: {}, shown: {} }, renderPersonal(before).shownKeys, at('2026-12-26'));
  const today = build({ accepted: [post], decisions });
  assert.deepEqual(keys(today).opened, ['post']);
  assert.match(personalSubject(today), /just opened/);
});

test('two unfinished applications for one program both stay, the earlier date first', () => {
  const history = [
    { id: 'essay', programId: 'a', name: 'Essay part', status: 'todo', nextDate: '2027-01-02' },
    { id: 'video', programId: 'a', name: 'Video part', status: 'todo', nextDate: '2027-01-20' },
  ];
  const digest = build({ programs: [program('a', openNow)], history });
  assert.deepEqual(keys(digest).due, ['h:essay', 'h:video']);
  assert.equal(card(digest, 'h:essay').title, 'Essay part');
  assert.equal(keys(digest).new, undefined);
});

test('a next step after the deadline does not hide the deadline', () => {
  const digest = build({ history: [{ id: 'z', name: 'Z', status: 'todo', nextDate: '2027-02-01', deadline: '2027-01-05' }] });
  assert.match(card(digest, 'h:z').badge.text, /Due 5 Jan/);
});

test('an unsent row marked Applied is not shown as unsent under Sent', () => {
  const decisions = { items: {}, shown: {} };
  decide(decisions, 'h:late', 'applied', { title: 'Late one', at: at('2027-01-10') });
  const digest = build({ now: at('2027-01-20'), decisions, history: [{ id: 'late', name: 'Late one', status: 'todo', nextDate: '2027-01-09', nextStep: 'Send it', flag: 'check' }] });
  assert.equal(card(digest, 'h:late').badge.text, 'Waiting to hear back');
  for (const out of [personalHtml(digest), personalText(digest)]) assert.doesNotMatch(out, /Not sent yet|NOT SENT|Check it was sent|CHECK|sent it, or missed it|Send it\b/);
});

test('a program whose opening day passed unannounced asks you to check, first in Opening next', () => {
  const digest = build({ programs: [program('dated', { opensOn: '2027-03-01' }), program('silent', { opensMonth: 11 })] });
  assert.deepEqual(keys(digest).upcoming, ['p:silent', 'p:dated']);
  assert.match(card(digest, 'p:silent').badge.text, /check the page/);
});

test('a deadline that could be read two ways is not shown as confirmed', () => {
  const post = { id: 'u', title: 'Youth Science Camp 2027', summary: 'Fully funded camp for students aged 15-18 from all countries.', deadline: '2027-01-03', deadlineUnconfirmed: true, url: 'https://example.org/u' };
  const digest = build({ accepted: [post] });
  assert.match(card(digest, 'u').badge.text, /confirm/);
  assert.deepEqual(digest.urgentNames, []);
});

test('the hosted list gets open, funded finds only, and never more than it accepts', () => {
  const now = new Date(2026, 11, 27, 12);
  const items = { a: { id: 'a', firstSeen: '2026-12-01' }, free: { id: 'free', lane: 'open' }, no: { id: 'no', dropped: 'not for teens' }, old: { id: 'old', deadline: '2026-12-26' }, today: { id: 'today', deadline: '2026-12-27', firstSeen: '2026-12-20' } };
  assert.deepEqual(hostedItems({ items }, now).map((item) => item.id), ['today', 'a']);
  const many = Object.fromEntries(Array.from({ length: HOSTED_MAX + 50 }, (_, i) => [`i${i}`, { id: `i${i}` }]));
  assert.equal(hostedItems({ items: many }, now).length, HOSTED_MAX);
});

test('OUTPUT-TWIN: one contest found at two addresses of its site is shown once, different ones both stay', () => {
  const post = (id, title, url, deadline = null) => ({
    id, title, url, deadline, summary: 'Free national olympiad for secondary-school students.', tldr: 'Free olympiad for secondary-school students.', kind: 'olympiad', lane: 'open', freeToEnter: true,
    format: 'in-person', levels: ['high-school'], minAge: 14, maxAge: 19, geo: { restricted: true, allowed: ['PL'], except: [], evidence: 'PL' }, renown: 2, factsVersion: 2, status: 'accepted', firstSeen: '2026-12-27', lastSeen: '2026-12-27',
  });
  const shown = (accepted) => { const digest = build({ accepted }); return [...digest.sections.flatMap((section) => section.items), ...(digest.small ?? [])].map((item) => item.id).sort(); };
  assert.deepEqual(shown([
    post('a', 'Olimpiada Testowa 2026/27 (LXX, Polish selection)', 'https://example.org/olimpiada.html'),
    post('b', 'Olimpiada Testowa, 70th edition (2026/27)', 'https://example.org/index/olimpiada.html', '2027-03-01'),
  ]), ['b']);
  assert.deepEqual(shown([
    post('a', 'Summer School (Physics)', 'https://example.org/physics'),
    post('b', 'Summer School (Chemistry)', 'https://example.org/chemistry'),
    post('c', 'Olimpiada Testowa', 'https://one.example.org/olimpiada'),
    post('d', 'Olimpiada Testowa', 'https://two.example.org/olimpiada'),
  ]), ['a', 'b', 'c', 'd']);
  assert.deepEqual(shown([
    post('a', 'Olimpiada Testowa', 'https://example.org/olimpiada', '2027-02-01'),
    post('b', 'Olimpiada Testowa', 'https://example.org/en/olimpiada', '2027-04-01'),
  ]), ['a', 'b']);
});

const yearly = (id, extra) => ({
  id, title: `Contest ${id}`, url: `https://example.org/${id}`, summary: 'Free contest for secondary-school students.', tldr: 'Free contest for secondary-school students.', kind: 'olympiad', lane: 'open', freeToEnter: true, deadline: null,
  format: 'in-person', levels: ['high-school'], minAge: 14, maxAge: 19, geo: { restricted: false, allowed: ['ANY'], except: [], evidence: 'any' }, renown: 2, factsVersion: 2, status: 'accepted', firstSeen: '2026-12-27', lastSeen: '2026-12-27', ...extra,
});

test('OUTPUT-ROUND: a contest between two rounds is never listed as open, it says when it is back', () => {
  const digest = build({ accepted: [
    yearly('month', { callState: 'closed', nextOpens: '2027-09' }),
    yearly('guess', { callState: 'closed', lastDeadline: '2026-08-15', kind: 'essay' }),
    yearly('once', { callState: 'closed', lastDeadline: '2026-08-15', kind: 'exchange' }),
    yearly('silent', { callState: 'closed' }),
    yearly('open', { callState: 'open' }),
    yearly('dated', { callState: 'closed', deadline: '2027-02-01' }),
  ] });
  const where = Object.fromEntries(digest.sections.flatMap((section) => section.items.map((item) => [item.id, [section.key, item.badge.text, item.open]])));
  assert.equal(where.month[0], where.guess[0]);
  assert.match(where.month[1], /Opens around September 2027/);
  assert.match(where.guess[1], /Due around August 2027 · confirm/);
  assert.equal(where.month[2], false);
  for (const id of ['once', 'silent']) assert.deepEqual(where[id], ['small', 'Closed now, next date not out yet', false], id);
  assert.equal(where.open[0], 'new');
  assert.equal(where.dated[0], 'new', 'a deadline still ahead wins over "closed"');
  assert.notEqual(where.month[0], 'new');
});

test('OUTPUT-ROUND: a yearly deadline before the "next opening" wins, so no round is announced too late', () => {
  const [row] = build({ accepted: [yearly('dna', { kind: 'essay', callState: 'closed', nextOpens: '2027-11', lastDeadline: '2018-04-25' })] }).sections.flatMap((section) => section.items);
  assert.match(row.badge.text, /Due around April 2027/);
});

test('OUTPUT-ROUND: once its month has come it asks to be checked', () => {
  const [row] = build({ now: at('2027-10-03'), accepted: [yearly('month', { callState: 'closed', nextOpens: '2027-09' })] }).sections.flatMap((section) => section.items);
  assert.match(row.badge.text, /Opened around September 2027, check if still open/);
});

test('OUTPUT-ROUND: the hosted list leaves out what is closed', () => {
  const items = { a: yearly('a', { lane: 'funded', callState: 'closed' }), b: yearly('b', { lane: 'funded', callState: 'open' }) };
  assert.deepEqual(hostedItems({ items }, NOW).map((item) => item.id), ['b']);
});

test('OUTPUT-TWIN: a post about a program with its own card is not a second row', () => {
  const programs = [program('math', dueIn('2027-04-30'), { name: 'Konkurs Prac Matematycznych im. Pawla Testowego (49th edition)' })];
  const ids = (accepted) => build({ programs, accepted }).sections.flatMap((section) => section.items).map((item) => item.key ?? item.id).sort();
  assert.deepEqual(ids([yearly('same', { title: 'Konkurs Prac Matematycznych im. Pawła Testowego', deadline: '2027-04-30' })]), ['p:math']);
  assert.equal(ids([yearly('other', { title: 'Konkurs Prac Fizycznych im. Anny Innej', deadline: '2027-04-30' })]).length, 2);
  assert.equal(ids([yearly('later', { title: 'Konkurs Prac Matematycznych im. Pawła Testowego', deadline: '2027-10-30' })]).length, 2, 'another round is news');
  const twins = build({ accepted: [yearly('a', { title: 'Złote Szkoły Test – VII edycja', deadline: '2027-03-04' }), yearly('b', { title: 'Złote Szkoły Test, 7th edition', deadline: '2027-03-04' })] });
  assert.equal(twins.sections.flatMap((section) => section.items).length, 1);
});

test('OUTPUT: of two that close on the same day, the renowned program names the email', () => {
  const base = { counts: { new: 0, list: 2 }, openedNames: [], shortDate: '27 Dec' };
  const quiz = { title: 'Online Quiz', days: 0, rank: 9 };
  const cern = { title: 'Excursion to CERN', days: 0, rank: 1 };
  assert.match(personalSubject({ ...base, urgentNames: [quiz, cern] }), /Excursion to CERN closes today/);
  assert.match(personalSubject({ ...base, urgentNames: [cern, { ...quiz, title: 'Sooner', days: -0 }, { ...quiz, days: 3 }] }), /Excursion to CERN closes today/);
});

test('OUTPUT: a program you want to retry shows even when its price fails your rule, with your own date', () => {
  const cost = { model: 'tuition-with-aid', tuition: { amount: 499, currency: 'USD' }, aid: 'partial', aidForInternational: null };
  const programs = [program('pricey', openNow, { tier: 2, cost }), program('tooold', openNow, { eligibility: { citizenship: 'any', residence: 'any', maxAge: 14 } })];
  const history = ['pricey', 'tooold'].map((id) => ({ id: `h-${id}`, programId: id, name: `Program ${id}`, status: 'missed', again: true, opensOn: '2027-08-25' }));
  const digest = build({ programs, history });
  assert.deepEqual(keys(digest).again, ['h:h-pricey'], 'too old stays out: that is final');
  assert.match(card(digest, 'h:h-pricey').badge.text, /Opens.*Aug/);
});
