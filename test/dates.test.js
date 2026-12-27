import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, mergeVerdict, parseDateIn } from '../src/analyze.js';
import { checkCatalogPages, cycleStatus, evaluateProgram, findProgram, normalizeEntry, programStartFor } from '../src/catalog.js';
import { pageHasDate, readOfficialPage, trustedReading } from '../src/page-reader.js';
import { normalizeProfile } from '../src/profile.js';

const at = (day) => new Date(`${day}T12:00:00`);
const NOW = at('2026-12-27');
const PROFILE = normalizeProfile({ birthDate: '2009-08-20', citizenship: ['PL'], residence: 'PL', classOf: 2028 });
const program = (cycle = {}, extra = {}) =>
  normalizeEntry({ id: 'zz-dates', name: 'Zed Program', url: 'https://example.org/zed', tier: 2, confidence: 0.9, format: 'in-person', cycle, ...extra });

/** Read one page night after night, keeping the saved state like the real job does. */
function watcher(entry, state = {}, readPages = null) {
  return async (day, text) => {
    const result = await checkCatalogPages([entry], {
      fetchPageText: async () => {
        if (text instanceof Error) throw text;
        return text;
      },
      now: at(day), state, readPages, save: false, force: true, logger: { log() {} },
    });
    const row = result.state[entry.id];
    return { row, change: result.changes[0]?.change ?? null, cycle: cycleStatus(entry, row, at(day)) };
  };
}

test('DATES-1/7: a month that is over is not listed as an upcoming opening', () => {
  const espr = program({ opensMonth: 12, programDates: 'August 2027' });
  assert.equal(cycleStatus(espr, null, at('2026-12-27')).next.date, '2026-12-01', 'still December');
  const february = cycleStatus(espr, null, at('2027-02-20'));
  assert.equal(february.next, null);
  assert.equal(february.badge, 'Should be open by now, check the page');
  assert.equal(february.opensOn, '2026-12-01', 'kept, so the page is still read daily');
  const july = cycleStatus(espr, null, at('2027-07-02'));
  assert.equal(july.next.date, '2027-12-01', 'rolled to the next round');
  assert.equal(july.year, 2028);
});

test('DATES-1/7: the deadline estimate wins over a passed opening month', () => {
  const cycle = cycleStatus(program({ opensMonth: 10, deadlineMonth: 2 }), null, at('2027-01-05'));
  assert.deepEqual(cycle.next, { date: '2027-02-28', kind: 'deadline', approx: true });
  const after = cycleStatus(program({ deadline: '2026-03-15', opensMonth: 11 }), null, NOW);
  assert.deepEqual(after.next, { date: '2027-03-15', kind: 'deadline', approx: true });
  assert.equal(cycleStatus(program({ opensOn: '2026-12-01', opensConfirmed: true }), null, NOW).status, 'open');
});

const MATHCAMP = 'Applications for the 2027 camp are now open. The application deadline is February 17, 2027.';

test('DATES-2: a deadline read from the page still closes the program after it passes', async () => {
  const night = watcher(program({ opensMonth: 1 }));
  assert.equal((await night('2027-02-17', MATHCAMP)).cycle.status, 'open');
  for (const day of ['2027-02-18', '2027-03-20', '2027-06-20']) {
    const { cycle, change, row } = await night(day, MATHCAMP);
    assert.equal(cycle.status, 'closed', day);
    assert.equal(change, null, day);
    assert.equal(row.lastDeadline, '2027-02-17');
  }
});

test('DATES-2: closed even when first read after the deadline', async () => {
  const text = 'Applications are now open. The application deadline is December 1, 2026.';
  assert.equal(readOfficialPage(text, NOW).pastDeadline, '2026-12-01');
  const { cycle } = await watcher(program())('2026-12-27', text);
  assert.equal(cycle.status, 'closed');
});

test('DATES-2/10: the AI answer is reused while the page is the same, so nothing flips back', async () => {
  let asked = 0;
  const readPages = async (pages) => {
    asked += 1;
    return new Map([[pages[0].id, { signal: 'closed', opensOn: null, opensApprox: false, deadline: null, snippet: 'x' }]]);
  };
  const night = watcher(program(), {}, readPages);
  const text = `Applications are now open. ${'More about the camp. '.repeat(20)}`;
  await night('2027-02-18', text);
  const second = await night('2027-02-19', text);
  assert.equal(asked, 1);
  assert.equal(second.row.signal, 'closed');
  assert.equal(second.change, null);
});

test('DATES-3: "not yet open" means soon, for this cycle', () => {
  const text = 'The PROMYS 2027 application is not yet open. Please check back later.';
  assert.equal(readOfficialPage(text, NOW).signal, 'opening');
  assert.equal(readOfficialPage('We are not currently accepting applications.', NOW).signal, 'closed');
  const promys = program({ opensMonth: 1, programDates: 'June 27 - August 6' });
  const cycle = cycleStatus(promys, { signal: 'opening' }, at('2027-01-05'));
  assert.deepEqual([cycle.status, cycle.label, cycle.year, cycle.opensOn], ['opening', 'Opens soon', 2027, '2027-01-01']);
  const passed = cycleStatus(promys, { signal: 'opening', lastDeadline: '2026-03-01' }, at('2027-01-05'));
  assert.equal(passed.status, 'opening');
});

test('DATES-4: a 2026-27 season or a recent 2026 opening stays open in January', () => {
  const now = at('2027-01-01');
  for (const text of [
    'The application for the 2026-27 season is now open. Apply online.',
    'The application for the 2026/27 season is now open.',
    'Nabór na rok szkolny 2026/27 trwa.',
    'ESPR applications opened on December 1, 2026.',
  ]) assert.equal(readOfficialPage(text, now).signal, 'open', text);
  assert.equal(readOfficialPage('Applications for 2026 are now open.', now).signal, null);
  assert.equal(readOfficialPage('Posted 2026-12-01. 2024 applications are closed.', now).signal, null);
});

test('DATES-5: an application window is read as a window', () => {
  const cases = [
    ['Rekrutacja trwa od 1 marca do 30 kwietnia 2027 r.', 'opening', '2027-03-01', '2027-04-30'],
    ['Zapisy trwają od 10 stycznia do 28 lutego 2027 r.', 'opening', '2027-01-10', '2027-02-28'],
    ['Rejestracja jest otwarta od 1 marca 2027 r.', 'opening', '2027-03-01', null],
    ['Applications are open between 1 March and 30 April 2027.', 'opening', '2027-03-01', '2027-04-30'],
    ['Nabór trwa od 1 października do 30 listopada 2026 r.', 'closed', null, null],
    ['Rekrutacja trwa od 1 grudnia do 30 stycznia 2027 r.', 'open', '2026-12-01', '2027-01-30'],
    ['Applications are open until 1 December 2026.', 'closed', null, null],
    ['Applications are open until 1 February 2027.', 'open', null, '2027-02-01'],
  ];
  for (const [text, signal, opensOn, deadline] of cases) {
    const reading = readOfficialPage(text, NOW);
    assert.deepEqual([reading.signal, reading.opensOn, reading.deadline], [signal, opensOn, deadline], text);
  }
});

test('DATES-6: a yearless opening day just gone is this year\'s, never a confirmed date next year', () => {
  const both = readOfficialPage('Applications open December 1 and close February 15, 2027.', NOW);
  assert.deepEqual([both.signal, both.opensOn], ['open', '2026-12-01']);
  const final = readOfficialPage('Applications open September 1. Application deadline: January 6, 2027.', at('2027-01-03'));
  assert.deepEqual([final.signal, final.opensOn], ['open', '2026-09-01']);
  assert.equal(readOfficialPage('Applications open December 1.', NOW).opensOn, '2026-12-01');
  assert.deepEqual([readOfficialPage('Applications open September 1.', NOW).signal, readOfficialPage('Applications will open on September 1.', NOW).opensOn], [null, null]);
  assert.equal(readOfficialPage('Applications open January 5.', NOW).opensOn, '2027-01-05');
  const guarded = cycleStatus(program({ deadline: '2027-02-15' }), { signal: 'open', opensOn: '2027-12-01' }, NOW);
  assert.deepEqual([guarded.status, guarded.next.date], ['open', '2027-02-15']);
});

test('DATES-8: a yearless deadline belongs to the year the post was written', () => {
  const post = (publishedAt, deadline) => ({ title: 'Fully funded summer program, no application fee', summary: `Ages 15-18. Deadline: ${deadline}.`, publishedAt });
  const old = classify(post('2026-11-20T00:00:00Z', '15 December'), { now: NOW });
  assert.deepEqual([old.deadline, old.status], ['2026-12-15', 'expired']);
  assert.equal(classify(post('2026-12-28T00:00:00Z', '30 December'), { now: at('2027-01-01') }).deadline, '2026-12-30');
  const fresh = classify(post('2026-12-20T00:00:00Z', '15 January'), { now: NOW });
  assert.equal(fresh.deadlineInferred, true);
  const verdict = { fullyFunded: true, applicationFee: false, deadline: null };
  assert.equal(mergeVerdict(fresh, verdict).deadline, null);
  const written = classify(post('2026-12-20T00:00:00Z', '15 January 2027'), { now: NOW });
  assert.equal(mergeVerdict(written, verdict).deadline, '2027-01-15');
});

test('DATES-8: glued text keeps its year, and an ambiguous slash date is the earlier one, unconfirmed', () => {
  assert.equal(parseDateIn('November 01, 2026Benefits', NOW), '2026-11-01');
  assert.equal(parseDateIn('1 November 2026Benefits', NOW), '2026-11-01');
  assert.equal(parseDateIn('02/03/2027', NOW), '2027-02-03');
  assert.equal(parseDateIn('01/06/2027', NOW), '2027-01-06');
  assert.equal(parseDateIn('02.03.2027', NOW), '2027-03-02', 'dots are day first');
  const reading = readOfficialPage('Application deadline: 02/03/2027', NOW);
  assert.deepEqual([reading.deadline, reading.deadlineApprox], ['2027-02-03', true]);
  const cycle = cycleStatus(program(), { signal: 'open', ...reading }, NOW);
  assert.equal(cycle.confirmed, false);
  assert.equal(cycle.next.approx, true);
});

test('DATES-9: a page that cannot be read does not reopen the program months later', async () => {
  const night = watcher(program({ opensMonth: 9 }));
  await night('2026-12-28', 'Applications are now open. Application deadline: January 6, 2027.');
  for (const day of ['2027-01-10', '2027-05-10', '2027-09-10']) assert.notEqual((await night(day, new Error('HTTP 403'))).cycle.status, 'open', day);
  const banner = watcher(program({ opensMonth: 9 }));
  await banner('2026-12-28', 'Applications are now open. Application deadline: January 6, 2027.');
  assert.equal((await banner('2027-05-10', 'Applications are now open.')).cycle.status, 'closed', 'old banner');
  assert.equal((await banner('2027-09-10', 'Applications are now open.')).cycle.status, 'open', 'usual month has come');
});

test('DATES-10: a blank reading is no news', async () => {
  const night = watcher(program({ opensMonth: 1 }));
  await night('2027-01-15', 'Applications are closed.');
  assert.equal((await night('2027-01-20', 'Applications are now open.')).change, 'opened');
  const blank = await night('2027-01-23', 'Loading, please wait.');
  assert.deepEqual([blank.cycle.status, blank.change], ['open', null]);
  const back = await night('2027-01-26', 'Applications are now open.');
  assert.equal(back.change, null);
  assert.equal(back.row.openedAt.slice(0, 10), '2027-01-20');
  assert.equal((await night('2027-02-20', 'Loading, please wait.')).row.signal, null, 'not carried for ever');
  assert.equal((await night('2027-02-23', 'Applications are now open.')).change, null);
});

test('DATES-10: rows from the old reader, or never read, are a first reading', async () => {
  const old = { 'zz-dates': { checkedAt: '2026-12-26T12:00:00Z', ok: true, signal: null } };
  assert.equal((await watcher(program(), old)('2026-12-27', 'Applications are now open.')).change, null);
  const night = watcher(program());
  await night('2026-12-26', new Error('HTTP 500'));
  assert.equal((await night('2026-12-27', 'Applications are now open.')).change, null);
});

test('DATES-11: an autumn program is checked against the year it really starts', () => {
  const autumn = program({ deadline: '2027-09-20', programDates: '19-21 November' }, { eligibility: { minAge: 14, maxAge: 17 } });
  assert.equal(evaluateProgram(autumn, PROFILE, { now: at('2027-07-02') }).year, 2027);
  const summer = program({ deadline: '2027-10-15', programDates: '20 June - 1 August' });
  assert.equal(cycleStatus(summer, null, NOW).year, 2028);
  const yygs = program({ programDates: 'Session I Jun 20 - Jul 2 (Early Action deadline was 2026-10-15)' });
  assert.equal(programStartFor(yygs, 2027), '2027-06-20');
});

test('DATES-12: a model\'s date needs the right year, and an over window is closed', () => {
  assert.ok(!pageHasDate('The deadline is 31 January 2026.', '2027-01-31'));
  assert.ok(pageHasDate('31 January 2026, and again 31 January 2027', '2027-01-31'));
  const page = 'The application deadline is 31 January 2026 for all applicants.';
  assert.equal(trustedReading({ status: 'open', deadline: '2027-01-31', quote: page }, page, NOW).deadline, null);
  const over = 'Applications are open until 1 December 2026';
  for (const deadline of ['2026-12-01', null]) assert.equal(trustedReading({ status: 'open', deadline, quote: over }, over, NOW).signal, 'closed');
  const bare = 'Applications are open until 31 January for everyone';
  assert.equal(trustedReading({ status: 'open', deadline: '2027-01-31', quote: bare }, bare, NOW).deadline, null);
});

test('DATES-13: the longest name wins, and a family acronym does not swallow its siblings', () => {
  const entry = (id, name, aliases = []) => normalizeEntry({ id, name, aliases });
  const list = [
    entry('promys', 'PROMYS at Boston University', ['PROMYS']),
    entry('promys-europe', 'PROMYS Europe'),
    entry('uwc-polska', 'UWC Poland national selection', ['UWC']),
    entry('sumac', 'Stanford University Mathematics Camp', ['SUMaC']),
    entry('ssp', 'Summer Science Program', ['SSP']),
    entry('jax', 'Jackson Laboratory Summer Student Program', ['JAX SSP']),
  ];
  for (const item of list) assert.equal(findProgram(item.name, list)?.id, item.id, item.name);
  assert.equal(findProgram('PROMYS Europe 2027 applications', list).id, 'promys-europe');
  assert.equal(findProgram('UWC ISAK Japan Summer School', list), null);
  assert.equal(findProgram('UWC applications for Polish students', list).id, 'uwc-polska');
  assert.equal(findProgram('SUMaC 2027 is open', list).id, 'sumac');
  assert.equal(findProgram('JAX SSP 2027', list).id, 'jax');
  assert.equal(findProgram('A sumac harvest festival', list), null);
});

test('DATES-5: a past "until" for something else does not close an open program', () => {
  const text = 'Applications are now open. Early bird discount until 1 December 2026. Final deadline 1 March 2027.';
  const reading = readOfficialPage(text, NOW);
  assert.equal(reading.signal, 'open');
  assert.equal(reading.deadline, '2027-03-01');
  assert.equal(readOfficialPage('Applications are open. Send your CV until 1 December 2026 for early review.', NOW).signal, 'open');
  assert.equal(readOfficialPage('Applications are open until 1 December 2026.', NOW).signal, 'closed');
});

test('DATES-6: the first date after "opens" is the opening day, not a later event date', () => {
  const reading = readOfficialPage('Registration opens December 1 and the event is from 3 to 5 May 2027.', NOW);
  assert.equal(reading.signal, 'open');
  assert.equal(reading.opensOn, '2026-12-01');
});

test('DATES-12: a past opening day in the quote is not a last day', () => {
  for (const quote of [
    'Applications opened on 1 December 2026. Apply by 15 January.',
    'Applications opened on 1 December 2026 and we do accept late entries.',
    'Applications are open from 1 December 2026 until 15 January.',
  ]) {
    assert.equal(trustedReading({ status: 'open', deadline: null, quote }, quote, NOW).signal, 'open', quote);
  }
});

test('DATES-2: a cached "opening" answer is asked again once its day arrives', async () => {
  const answers = [
    { signal: 'opening', opensOn: '2027-01-05', opensApprox: false, deadline: null, snippet: 'x' },
    { signal: 'open', opensOn: '2027-01-05', opensApprox: false, deadline: null, snippet: 'x' },
  ];
  const night = watcher(program(), {}, async (pages) => new Map([[pages[0].id, answers.shift()]]));
  const text = 'Read about the camp and its dates. '.repeat(10);
  await night('2027-01-02', text);
  assert.equal((await night('2027-01-05', text)).row.signal, 'open');
});

test('DATES-1: a later-year card does not carry the "check the page" badge', () => {
  const entry = program({ opensMonth: 12, programDates: 'August 2027' }, { eligibility: { minAge: 19, maxAge: 25 } });
  const result = evaluateProgram(entry, PROFILE, { now: at('2027-02-20') });
  assert.equal(result.verdict, 'later');
  assert.equal(result.cycle.badge, undefined);
  assert.ok(!result.cycle.checkNow);
});

test('DATES-8: a closed call the AI gives no deadline for stays closed; odd post dates fall back', () => {
  const post = { title: 'Fully funded summer program', summary: 'No application fee. Deadline: 15 December.', publishedAt: '', firstSeen: '2026-11-20' };
  const item = classify(post, { now: NOW });
  assert.equal(item.deadline, '2026-12-15');
  assert.equal(mergeVerdict(item, { fullyFunded: true, applicationFee: false, deadline: null }).deadline, '2026-12-15');
});

test('a deadline that is only a habit or a guess is shown as one to confirm', async () => {
  const { isEstimatedDeadline, mergeVerdict } = await import('../src/analyze.js');
  const guess = (summary) => isEstimatedDeadline({ deadline: '2027-03-01', summary });
  for (const text of ['Deadline: Est. Nov 3, 2027', 'deadline has usually been about 1 March, 2027 date unknown', 'Deadline: approx. 1 March', 'Closes around 1 March']) assert.equal(guess(text), true, text);
  for (const text of ['Deadline: March 1, 2027. Usually popular', 'Apply by 3 March 2027. About the program']) assert.equal(guess(text), false, text);
  const verdict = { fullyFunded: false, applicationFee: false, kind: 'essay', highSchool: true, freeToEnter: true, reason: 'r' };
  const item = { id: 'g', title: 'Essay contest', deadline: '2099-03-01', summary: '' };
  assert.equal(mergeVerdict(item, { ...verdict, deadline: null }).deadlineUnconfirmed, true, 'the AI saw no firm date');
  assert.equal(mergeVerdict(item, { ...verdict, deadline: '2099-03-01' }).deadlineUnconfirmed, false);
});
