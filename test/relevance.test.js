import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isEstimatedDeadline } from '../src/analyze.js';
import { extractAgePolicy, FACTS_VERSION } from '../src/eligibility.js';
import { matchItem } from '../src/match.js';
import { preparePersonalDigest, renderPersonal } from '../src/personal-digest.js';
import { normalizeProfile } from '../src/profile.js';
import { prizeValue, weighPost } from '../src/relevance.js';

const NOW = new Date(2026, 11, 27, 12);
const profile = normalizeProfile({
  birthDate: '2009-08-20',
  citizenship: ['PL'],
  residence: 'PL',
  classOf: 2028,
  interests: ['ai', 'physics', 'mathematics', 'entrepreneurship'],
  formats: ['in-person', 'hybrid'],
  fees: 'aid-covers-full',
});
const EVERYONE = { restricted: false, allowed: [], except: [] };
const LOCAL = { restricted: null, allowed: [], except: [] };
let n = 0;
const post = (title, more = {}) => ({
  id: `r${(n += 1)}`, title, url: `https://site${n}.org/page`, tldr: null, summary: '', kind: 'competition', lane: 'open', status: 'accepted', freeToEnter: true,
  applicationFee: 'none', factsVersion: 2, levels: ['high-school'], minAge: 14, maxAge: 18, format: 'in-person', geo: EVERYONE, renown: 1, deadline: '2027-02-10', firstSeen: '2026-12-27', dropped: null, ...more,
});
const weigh = (item, who = profile) => weighPost(item, matchItem(item, who, { now: NOW }), who, NOW);

test('the email keeps what fits you; the long tail goes to the dashboard', () => {
  assert.equal(weigh(post('International AI Olympiad', { renown: 2 })).main, true);
  assert.equal(weigh(post('Mathematical modelling week', { tldr: 'A camp with flights and room paid.', kind: 'camp' })).main, true);
  assert.equal(weigh(post('Prompt poem of the month', { prize: '$100 and publication' })).main, false);
  assert.equal(weigh(post('City zoo youth volunteers', { kind: 'volunteering', geo: LOCAL })).main, false);
  assert.equal(weigh(post('AI hack weekend', { geo: LOCAL })).main, false, 'nationality not stated and nothing special: probably locals');
  assert.equal(weigh(post('Poetry contest for people with a certified disability', { renown: 3 })).main, false);
  assert.equal(weigh(post("European Girls' Mathematical Olympiad", { renown: 3 })).main, false);
  assert.equal(weigh(post("European Girls' Mathematical Olympiad", { renown: 3 }), { ...profile, gender: 'female' }).main, true);
  // Without interests in the profile nothing is held back.
  assert.equal(weigh(post('Prompt poem of the month'), { ...profile, interests: [] }).main, true);
});

test('smaller finds are counted in the email, listed on the dashboard, and never announced as shown', () => {
  const poem = post('Prompt poem of the month');
  const digest = preparePersonalDigest({ now: NOW, profile, accepted: [post('International AI Olympiad', { renown: 2 }), poem], links: false });
  assert.deepEqual(digest.sections.find((section) => section.key === 'small').items.map((card) => card.title), ['Prompt poem of the month']);
  const { html, text, shownKeys } = renderPersonal(digest);
  assert.ok(!html.includes('Prompt poem') && !text.includes('Prompt poem') && !shownKeys.includes(poem.id));
  assert.match(html, /1 smaller finds are only on your dashboard/);
});

test('something you saved stays in the email whatever its topic', () => {
  const poem = post('Prompt poem of the month');
  const digest = preparePersonalDigest({ now: NOW, profile, accepted: [poem], links: false, decisions: { items: { [poem.id]: { action: 'save', at: NOW.toISOString(), title: poem.title } }, shown: {} } });
  assert.ok(!digest.sections.some((section) => section.key === 'small'));
  assert.ok(renderPersonal(digest).html.includes('Prompt poem'));
});

test('one page with one closing date is listed once', () => {
  const a = post('Machina essay competition on AI', { renown: 2, url: 'https://symsys.org/essay/' });
  const b = post('Symbolic Systems Society AI prize', { renown: 2, url: 'https://www.symsys.org/essay' });
  const c = post('Another AI prize on the same page', { renown: 2, url: 'https://symsys.org/essay', deadline: '2027-03-01' });
  const digest = preparePersonalDigest({ now: NOW, profile, accepted: [a, b, c], links: false });
  assert.equal(digest.sections.flatMap((section) => section.items).length, 2);
});

test('prizes are compared in rough dollars', () => {
  assert.equal(prizeValue('$25 gift card'), 25);
  assert.equal(prizeValue('Up to $10,000 and a trip'), 10000);
  assert.equal(prizeValue('nagroda 6000 zł'), 1500);
  assert.equal(prizeValue('€5k'), 5000);
  assert.equal(prizeValue('publication'), 0);
});

test('an oldest age is not read as the youngest', () => {
  for (const [text, max] of [['Open to students under age 20', 19], ['Aged 19 or younger on the closing date', 19], ['Applicants must be age 18 or under', 18]]) {
    const policy = extractAgePolicy(text);
    assert.deepEqual([policy.minAge, policy.maxAge], [null, max], text);
  }
  assert.equal(extractAgePolicy('You must be at least 16 years old').minAge, 16);
  assert.equal(extractAgePolicy('Aged 16 or over').minAge, 16);
});

test('a deadline the listing calls an estimate is shown as one, and next year\'s round stays off the email', () => {
  const base = { id: 'x', title: 'World Maths Modelling Contest', url: 'https://x.org', kind: 'competition', renown: 2, lane: 'open', interests: [], geo: { restricted: false, allowed: ['ANY'], except: [] } };
  const row = (deadline, summary) => ({ ...base, deadline, summary });
  assert.equal(isEstimatedDeadline(row('2027-11-03', 'Deadline: Est. Nov 3, 2027 Who can apply: anyone')), true);
  assert.equal(isEstimatedDeadline(row('2027-11-03', 'Deadline: Nov 3, 2027. Established in 1990.')), false);
  assert.equal(weigh(row('2027-11-03', 'International maths contest. Deadline: Est. Nov 3, 2027')).main, false);
});

test('"nationality not stated" does not hide a rule in the text', () => {
  const item = { id: 'y', title: 'Youth Exchange', url: 'https://y.org', factsVersion: FACTS_VERSION, geo: { restricted: null, allowed: [], except: [] }, summary: 'Fully funded. Who can apply: U.S. citizens aged 15 to 18.' };
  assert.equal(matchItem(item, profile, { now: NOW }).verdict, 'ineligible');
});

test('a funded offer that never mentions school students stays on the dashboard', () => {
  const funded = (title, more = {}) => post(title, { lane: 'funded', fullyFunded: true, kind: 'scholarship', levels: [], minAge: null, maxAge: null, tldr: 'Fully funded, flights and housing paid.', ...more });
  assert.equal(weigh(funded('Cambridge degree scholarship')).main, false);
  assert.equal(weigh(funded('Youth diplomacy forum in London')).main, true, 'could well be meant for you');
  assert.equal(weigh(funded('Research scholarship', { levels: ['high-school'] })).main, true);
  assert.equal(weigh(funded('Research scholarship', { under18: 'yes' })).main, true);
  assert.equal(weigh(funded('Research scholarship', { tldr: null, summary: 'Fully funded.' })).main, true, 'not read by the AI yet: undecided');
});

test('contests of US school clubs are for their members', () => {
  const verdict = (title, more = {}) => matchItem(post(title, { geo: LOCAL, factsVersion: FACTS_VERSION, ...more }), profile, { now: NOW }).verdict;
  for (const title of ['Finance Operations Research (DECA)', 'HOSA Organizational Leadership', 'BPA WSAP (355) Python Programming', 'SkillsUSA Computer Programming']) assert.equal(verdict(title), 'ineligible', title);
  assert.notEqual(verdict('Decadal survey essay contest'), 'ineligible');
  assert.notEqual(verdict('DECA Poland open final', { geo: EVERYONE }), 'ineligible', 'the page says everyone may enter');
});
