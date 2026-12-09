import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCatalog, loadCatalog } from '../src/catalog.js';
import { actionLinks, decide, markShown, stateOf, verifyToken } from '../src/decisions.js';
import { personalHtml, personalSubject, personalText, preparePersonalDigest } from '../src/personal-digest.js';
import { normalizeProfile } from '../src/profile.js';
import { verifyActionToken } from '../cloud/functions/_lib/sign.js';

const NOW = new Date('2026-12-08T12:00:00');
const NEXT_DAY = new Date('2026-12-09T12:00:00');
const PROFILE = normalizeProfile({
  birthDate: '2010-04-12',
  citizenship: ['PL'],
  residence: 'PL',
  classOf: 2029,
  educationLevel: 'high-school',
  interests: ['physics', 'ai'],
  formats: ['in-person', 'hybrid'],
  fees: 'aid-covers-full',
  paidMinTier: 2,
});

const catalog = evaluateCatalog(
  loadCatalog().filter((program) => ['yygs', 'rsi-mit', 'promys', 'bezos-scholars'].includes(program.id)),
  PROFILE,
  { now: NOW },
);
const accepted = [
  {
    id: 'summer',
    title: 'Fully Funded Physics Summer School in Germany 2027',
    summary: 'A fully funded residential summer school in Heidelberg for high school students aged 15-18 from all countries. July 2027.',
    deadline: '2026-12-15',
    url: 'https://example.org/a',
    sourceName: 'Test',
  },
  {
    id: 'canada',
    title: 'Youth Leadership Summit 2027 in Canada',
    summary: 'Fully funded summit for youth aged 16-17. You must live in Canada to apply.',
    deadline: '2027-01-15',
    url: 'https://example.org/b',
    sourceName: 'Test',
  },
  {
    id: 'vague',
    title: 'International Youth Science Forum 2027',
    summary: 'Fully funded science forum held in Prague.',
    deadline: '2027-02-15',
    url: 'https://example.org/c',
    sourceName: 'Test',
  },
];

const emptyDecisions = () => ({ version: 1, items: {}, shown: {} });
const sectionKeys = (digest) => Object.fromEntries(digest.sections.map((section) => [section.key, section.items.map((card) => card.key)]));

test('first digest sorts items into due / new / coming up / plan ahead / maybe', () => {
  const digest = preparePersonalDigest({ now: NOW, profile: PROFILE, accepted, catalog, decisions: emptyDecisions(), links: false });
  const keys = sectionKeys(digest);
  assert.deepEqual(keys.due, ['summer']);
  assert.deepEqual(keys.new, ['p:yygs']);
  assert.deepEqual(keys.upcoming, ['p:promys']);
  assert.deepEqual(keys.later, ['p:rsi-mit']);
  assert.deepEqual(keys.maybe, ['vague']);
  assert.equal(digest.counts.dropped.country, 1);
  assert.match(personalSubject(digest), /closes in 7 days · 1 new for you/);
});

test('saved stays on the list, dismissed disappears, applied moves to Applied', () => {
  const decisions = emptyDecisions();
  decide(decisions, 'p:yygs', 'save', { at: NOW });
  decide(decisions, 'summer', 'dismiss', { at: NOW });
  decide(decisions, 'p:promys', 'applied', { at: NOW });
  markShown(decisions, ['p:yygs', 'summer', 'p:promys', 'vague', 'p:rsi-mit'], NOW);

  const digest = preparePersonalDigest({ now: NEXT_DAY, profile: PROFILE, accepted, catalog, decisions, links: false });
  const keys = sectionKeys(digest);
  assert.deepEqual(keys.list, ['p:yygs']);
  assert.deepEqual(keys.applied, ['p:promys']);
  assert.equal(keys.new, undefined, 'nothing is new the second day');
  assert.ok(!JSON.stringify(keys).includes('"summer"'));
  assert.equal(digest.counts.hidden, 1);
  assert.equal(digest.sections.find((section) => section.key === 'list').items[0].saved, true);
});

test('snooze hides for 7 days, undo clears', () => {
  const decisions = emptyDecisions();
  decide(decisions, 'vague', 'snooze', { at: NOW });
  assert.equal(stateOf(decisions, 'vague', NOW), 'snoozed');
  assert.equal(stateOf(decisions, 'vague', new Date('2026-12-16T12:00:00')), null);
  decide(decisions, 'p:yygs', 'save', { at: NOW });
  assert.equal(decide(decisions, 'p:yygs', 'undo'), null);
  assert.equal(stateOf(decisions, 'p:yygs'), null);
  assert.throws(() => decide(decisions, 'x', 'delete-everything'), /Unknown action/);
});

test('digest renders text and HTML with action links when configured', () => {
  const digest = preparePersonalDigest({
    now: NOW,
    profile: PROFILE,
    accepted,
    catalog,
    decisions: emptyDecisions(),
    links: { baseUrl: 'https://watch.example.dev/', secret: 'test-secret' },
  });
  const card = digest.sections.find((section) => section.key === 'new').items[0];
  assert.deepEqual(card.actions.map((link) => link.action), ['save', 'applied', 'snooze', 'dismiss']);
  assert.ok(card.actions[0].url.startsWith('https://watch.example.dev/a?t='));
  assert.match(personalHtml(digest), /Yale Young Global Scholars/);
  assert.match(personalText(digest), /NEW FOR YOU/);
});

test('signed links verify locally and on the hosted site, and reject tampering', async () => {
  const [link] = actionLinks('p:yygs', 'YYGS', { baseUrl: 'https://watch.example.dev', secret: 'test-secret' });
  const token = new URL(link.url).searchParams.get('t');

  assert.equal(verifyToken('test-secret', token).k, 'p:yygs');
  assert.equal(verifyToken('wrong-secret', token), null);
  assert.equal(verifyToken('test-secret', token, new Date(Date.now() + 200 * 86_400_000)), null, 'expired');

  const cloud = await verifyActionToken('test-secret', token);
  assert.equal(cloud.k, 'p:yygs');
  assert.equal(cloud.a, 'save');
  assert.equal(await verifyActionToken('wrong-secret', token), null);

  const [body, mac] = token.split('.');
  const forged = Buffer.from(JSON.stringify({ k: 'p:yygs', a: 'dismiss', e: 99999 })).toString('base64url');
  assert.equal(await verifyActionToken('test-secret', `${forged}.${mac}`), null);
  assert.equal(await verifyActionToken('test-secret', `${body}.`), null);
});
