import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkCatalogPages, cycleStatus } from '../src/catalog.js';
import { printsDate, saysExtended } from '../src/page-reader.js';

const NOW = new Date(2026, 11, 27, 12);
const entry = (cycle, more = {}) => ({ id: 'camp', name: 'Test Maths Camp', url: 'https://camp.org/apply', tier: 1, status: 'active', cycle, evidence: [], ...more });
const read = async (program, pages) => {
  const { state } = await checkCatalogPages([program], { fetchPageText: async (url) => pages[url] ?? '', now: NOW, save: false, force: true, state: {}, logger: {} });
  return cycleStatus(program, state.camp, NOW);
};

test('a day is found in the usual spellings, and not under another year', () => {
  for (const text of ['closes midday 8 March', 'March 8th, 2027', 'do 8 marca 2027 r.', 'termin: 08.03.2027', '2027-03-08', 'open March 8-28, 2027', 'od 1 do 8 marca']) assert.equal(printsDate(text, '2027-03-08'), true, text);
  for (const text of ['8 March 2026', '18 March', 'March 28', 'March 2027', '08.04.2027', '8 May']) assert.equal(printsDate(text, '2027-03-08'), false, text);
});

test('a hand-checked deadline stands while the page still prints it', async () => {
  const program = entry({ deadline: '2027-03-08', deadlineConfirmed: true, opensOn: '2027-01-06', opensConfirmed: true });
  const page = 'Key dates 2027. Applications close for returning students: 25 January 2027. First-year students: opening date 6 January, closing date midday 8 March.';
  const cycle = await read(program, { 'https://camp.org/apply': page });
  assert.deepEqual([cycle.status, cycle.deadline, cycle.opensOn], ['opening', '2027-03-08', '2027-01-06']);
});

test('the date may be on the page it was taken from', async () => {
  const program = entry({ deadline: '2027-03-08', deadlineConfirmed: true }, { evidence: [{ url: 'https://camp.org/dates', quote: 'x' }] });
  const pages = { 'https://camp.org/apply': 'Applications are open. Aid deadline: 1 February 2027.', 'https://camp.org/dates': 'Apply by 8 March 2027.' };
  assert.equal((await read(program, pages)).deadline, '2027-03-08');
});

test('a page that moved the date wins', async () => {
  const program = entry({ deadline: '2027-01-10', deadlineConfirmed: true });
  assert.equal(saysExtended('The deadline has been extended'), true);
  assert.equal(saysExtended('Write an extended essay'), false);
  const moved = await read(program, { 'https://camp.org/apply': 'Applications are open. The deadline has been extended from January 10, 2027. Application deadline: January 20, 2027.' });
  assert.equal(moved.deadline, '2027-01-20');
  const replaced = await read(program, { 'https://camp.org/apply': 'Applications are open. Application deadline: 20 January 2027.' });
  assert.equal(replaced.deadline, '2027-01-20');
});

test('"closed" about another round does not hide a round that is still ahead', async () => {
  const program = entry({ deadline: '2027-01-31', deadlineConfirmed: true });
  const cycle = await read(program, { 'https://camp.org/apply': 'Early admissions: applications are closed. Regular application deadline: January 31, 2027.' });
  assert.deepEqual([cycle.status, cycle.deadline], ['open', '2027-01-31']);
});

test('a page that still shows other dates is not believed before readFrom', () => {
  const program = entry({ opensMonth: 8, deadlineMonth: 10, readFrom: '2027-07-20' });
  const live = { signal: 'open', deadline: '2027-01-10', checkedAt: NOW.toISOString(), lastReadAt: NOW.toISOString(), signalAt: NOW.toISOString() };
  assert.equal(cycleStatus(program, live, NOW).status, 'opening');
  assert.equal(cycleStatus({ ...program, cycle: { ...program.cycle, readFrom: '2026-12-01' } }, live, NOW).status, 'open');
});

test('ROUND: what the AI says about this round is stored, and a date still ahead beats it', async () => {
  const { mergeVerdict } = await import('../src/analyze.js');
  const { dateKey } = await import('../src/util.js');
  const { updateStore } = await import('../src/store.js');
  const day = (days) => dateKey(new Date(Date.now() + days * 86_400_000));
  const item = { id: 'x', title: 'Olimpiada', url: 'https://example.org/x', summary: '', deadline: null };
  const verdict = { fullyFunded: false, applicationFee: false, kind: 'olympiad', highSchool: true, freeToEnter: true, reason: 'r' };
  const facts = (extra) => { const { callState, nextOpens, lastDeadline, deadline } = mergeVerdict(item, { ...verdict, ...extra }); return { callState, nextOpens, lastDeadline, deadline }; };

  assert.deepEqual(facts({ callState: 'closed', nextOpens: day(200).slice(0, 7), deadline: day(-60) }), { callState: 'closed', nextOpens: day(200).slice(0, 7), lastDeadline: day(-60), deadline: null });
  assert.deepEqual(facts({ callState: 'closed', nextOpens: day(200).slice(0, 7), deadline: day(30) }), { callState: 'open', nextOpens: null, lastDeadline: null, deadline: day(30) });
  assert.equal(facts({ callState: 'closed', nextOpens: '2019-09', deadline: null }).nextOpens, null, 'a month gone by is no next round');
  assert.equal(facts({ callState: 'closed', nextOpens: 'autumn', deadline: null }).nextOpens, null);
  assert.equal(facts({ callState: 'unknown', deadline: null }).callState, null);

  const store = { items: {} };
  updateStore(store, [mergeVerdict(item, { ...verdict, callState: 'closed', nextOpens: day(200).slice(0, 7), deadline: day(-60) })]);
  assert.equal(store.items.x.callState, 'closed');
  assert.equal(store.items.x.lastDeadline, day(-60));
  updateStore(store, [mergeVerdict(item, { ...verdict, callState: 'open', deadline: day(20) })]);
  assert.deepEqual([store.items.x.callState, store.items.x.nextOpens, store.items.x.lastDeadline, store.items.x.deadline], ['open', null, null, day(20)]);
});
