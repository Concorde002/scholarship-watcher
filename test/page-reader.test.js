import test from 'node:test';
import assert from 'node:assert/strict';
import { futureDeadlines, latestYear, pageHasDate, readOfficialPage, relevantText, trustedReading } from '../src/page-reader.js';
import { pageTextFromHtml } from '../src/fetch-sources.js';

const NOW = new Date('2026-12-26T12:00:00');

/** [page text, expected signal, expected opening date, expected deadline] - most are taken from real pages. */
const CASES = [
  ['There are no applications open at this time. For more information about TASS', 'closed'],
  ['TASS applications are open to high school sophomores and juniors.', null],
  ['Applications for European Space Camp 2027 will open on the 1st of February 2027.', 'opening', '2027-02-01'],
  ['Deadlines January 4, 2027: Applications open at 10:00 AM Eastern Standard Time.', 'opening', '2027-01-04', null],
  ['PROMYS Europe 2027 Applications will open in January Sign up to be notified', 'opening', '2027-01-01'],
  ['Applications for RSI 2027 are closed. No late applications will be considered.', 'closed'],
  ['THE YYGS APPLICATION IS NOW OPEN! Application deadline: January 6, 2027.', 'open', null, '2027-01-06'],
  ['The 2027 application will open on January 2, 2027. Application Deadline: February 15, 2027', 'opening', '2027-01-02', '2027-02-15'],
  ['Applications for ESPR 2027 are open until 18 January 2027, 23:59 Anywhere on Earth.', 'open', null, '2027-01-18'],
  ['Applications open December 1, 2026 and close January 12, 2027.', 'open', '2026-12-01', '2027-01-12'],
  ['Applications for 2027 are now open. Application deadline: 12 March 2027.', 'open', null, '2027-03-12'],
  ['Applications for the 2027 program are open! Apply by February 1, 2027.', 'open', null, '2027-02-01'],
  ['Registration for the 2027 olympiad is currently closed.', 'closed'],
  ['Applications for summer 2027 open on 5 January 2027.', 'opening', '2027-01-05'],
  ['We are now accepting applications for Summer 2027.', 'open'],
  ['Rejestracja na 12. edycję jest już otwarta!', 'open'],
  ['Nabór wniosków rusza 1 marca 2027 r. i potrwa do 31 marca 2027 r.', 'opening', '2027-03-01'],
  ['Once the application is open, we suggest you create an account.', null],
  ['Apply Now! Tuition & Aid', 'weak-open'],
  ['Apply now. Application deadline: 12 March 2027', 'open', null, '2027-03-12'],
  ['2024 applications are closed. Learn about our mission.', null],
  ['Applications for 2026 are closed. Applications for 2027 will open in September 2027.', 'opening', '2027-09-01'],
  ['Applications are not yet open. Check back in spring.', 'opening'],
  ['The museum opens doors daily.', null],
  ['Trwa nabór do programu. Zgłoszenia przyjmujemy do 9 stycznia 2027 r.', 'open', null, '2027-01-09'],
  ['Rekrutacja do 13. edycji rozpocznie się 14 stycznia 2027 r.', 'opening', '2027-01-14', null],
  ['Rekrutacja została zakończona. Dziękujemy za zgłoszenia.', 'closed'],
  ['Rekrutacja trwa do 20 lutego 2027 roku.', 'open', null, '2027-02-20'],
  ['Rejestracja ruszy w październiku 2027', 'opening', '2027-10-01'],
];

for (const [text, signal, opensOn, deadline] of CASES) {
  test(`page says "${text.slice(0, 60)}" → ${signal}`, () => {
    const reading = readOfficialPage(text, NOW);
    assert.equal(reading.signal, signal);
    if (opensOn !== undefined) assert.equal(reading.opensOn, opensOn);
    if (deadline !== undefined) assert.equal(reading.deadline, deadline);
  });
}

test('futureDeadlines ignores offer, payment and opening dates', () => {
  const text = 'Applications close January 6, 2027. Admitted students must accept their offer by December 28, 2026.';
  assert.deepEqual(futureDeadlines(text, NOW), ['2027-01-06']);
  assert.deepEqual(futureDeadlines('Termin nadsyłania prac: 31.03.2027', NOW), ['2027-03-31']);
});

test('latestYear ignores copyright lines', () => {
  assert.equal(latestYear('Summer 2026 program. © 2027 Example University', NOW), 2026);
});

test('words in neighbouring blocks are not glued together', () => {
  const html = `<html><body><main><h2>Applications closed</h2><p>${'The window for 2026 has closed. '.repeat(20)}</p><ul><li>Opened November 2, 2026</li><li>2027 Applications due</li></ul></main></body></html>`;
  const text = pageTextFromHtml(html);
  assert.match(text, /Applications closed The window/);
  assert.match(text, /2026 2027 Applications due/);
});

test('script-rendered pages still give their embedded text', () => {
  const html = `<html><head><title>Camp</title></head><body><div id="root"></div><script id="__NEXT_DATA__" type="application/json">{"props":{"text":"Applications for the 2027 camp are now open until 12 March 2027 for everyone"}}</script></body></html>`;
  assert.equal(readOfficialPage(pageTextFromHtml(html), NOW).signal, 'open');
});

test('an AI reading only counts with a real quote and real dates', () => {
  const page = 'Submit your proposal between 1 December 2026 and 12 March 2027 (23:59 CET). Winners go to CERN.';
  const good = { status: 'open', opensOn: '2026-12-01', deadline: '2027-03-12', quote: 'Submit your proposal between 1 December 2026 and 12 March 2027' };
  assert.deepEqual(trustedReading(good, page, NOW), { signal: 'open', opensOn: '2026-12-01', opensApprox: false, deadline: '2027-03-12', snippet: good.quote });
  assert.equal(trustedReading({ ...good, quote: 'Applications are open for everyone in the world' }, page, NOW), null, 'invented quote');
  assert.equal(trustedReading({ ...good, deadline: '2027-04-30' }, page, NOW).deadline, null, 'invented date');
  assert.equal(trustedReading({ ...good, status: 'unknown' }, page, NOW), null);
});

test('pageHasDate knows the common ways to write a day', () => {
  for (const text of ['12 March 2027', 'March 12th', '12.03.2027', '2027-03-12', '12 marca 2027 r.', '3/12/27']) assert.ok(pageHasDate(text, '2027-03-12'), text);
  assert.ok(!pageHasDate('21 March 2027', '2027-03-12'));
});

test('relevantText keeps the dates of a long page', () => {
  const long = `${'About our wonderful campus and its trees. '.repeat(300)}Application deadline: 5 February 2027. ${'More about dining halls. '.repeat(300)}`;
  const short = relevantText(long, 1500);
  assert.ok(short.length <= 1600);
  assert.match(short, /5 February 2027/);
});
