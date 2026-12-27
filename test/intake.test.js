import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { judgePosts } from '../src/judge.js';
import { fetchPageText, fetchSource, fetchText, pageTextFromHtml, parseHtml } from '../src/fetch-sources.js';
import { updateStore } from '../src/store.js';
import { groupReposts, JUDGE_VERSION, loadJudged, saveQueue, loadQueue, triage } from '../src/triage.js';
import { fingerprint, similarTitles } from '../src/util.js';
import { normalizeProfile } from '../src/profile.js';

const NOW = new Date('2026-12-27T10:00:00');
const PROFILE = normalizeProfile({ birthDate: '2009-08-20', citizenship: ['PL'], residence: 'PL', classOf: 2028, educationLevel: 'high-school', formats: ['in-person', 'hybrid'], fees: 'aid-covers-full', paidMinTier: 2 });
const post = (id, title, summary = '') => ({ id, title, summary, url: `https://example.org/${id}`, sourceId: 's', sourceName: 'S', sourceType: 'rss', publishedAt: '2026-12-20T00:00:00Z' });
const temp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'intake-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
async function serve(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

test('Cyrillic headlines that share only a year or a number stay apart', () => {
  const pairs = [
    ['Олимпиада по математике 2027', 'Летний лагерь 2027'],
    ['Конкурс эссе 2027', 'Летняя школа в Японии 2027'],
    ['8 международных конкурсов для школьников', '8 международных конференций для школьников'],
  ];
  for (const [left, right] of pairs) {
    assert.notEqual(fingerprint(left), fingerprint(right));
    assert.equal(similarTitles(left, right), false, `${left} / ${right}`);
  }
  assert.equal(similarTitles('Летняя школа в Японии 2027', '🇯🇵 Летняя школа в Японии 2027!'), true);
  assert.equal(fingerprint('Летняя школа в Японии 2027'), fingerprint('🇯🇵 Летняя школа в Японии 2027!'));
});

test('programs that share only generic words are not reposts of each other', () => {
  const different = [
    ['Bocconi Summer School for High School Students', 'Warsaw Summer School for High School Students (Kozminski University)'],
    ['Phillips Exeter Academy — International Boarding & Financial Aid', 'Phillips Academy Andover — International Boarding & Financial Aid'],
    ['Rice University Pre-College Program', 'Columbia University Pre-College Programs'],
    ['Harvard Crimson Global Essay Competition', 'Harvard Crimson Business Competition'],
    ['USACO (USA Computing Olympiad)', 'USA Biology Olympiad'],
    ['Summer School for High School Students', 'Bocconi Summer School for High School Students'],
  ];
  for (const [left, right] of different) assert.equal(similarTitles(left, right), false, `${left} / ${right}`);
  const reposts = groupReposts([post('1', 'Bocconi Summer School for High School Students'), post('2', 'Bocconi Summer School for High School Students 2027')]);
  assert.equal(reposts.reposts.length, 1);
});

test('a reopened list row loses its old verdict and dates, a plain re-read does not', () => {
  const store = { items: {} };
  const row = { id: 'x1', title: 'Grant X', url: 'https://example.org/x', edition: 'soon', opensOn: '2027-02-01', deadline: null };
  updateStore(store, [row], NOW);
  store.items.x1.dropped = 'Deadline has passed';
  updateStore(store, [{ ...row, opensOn: null }], NOW);
  assert.equal(store.items.x1.dropped, null);
  assert.equal(store.items.x1.opensOn, '2027-02-01', 'same edition: a pass without the date keeps it');
  updateStore(store, [{ ...row, edition: 'open', opensOn: null, deadline: '2027-03-01' }], NOW);
  assert.equal(store.items.x1.opensOn, null);
});

test('an oversized, compressed, or binary page is refused', async (t) => {
  const bomb = gzipSync(Buffer.from('<p>x</p>'.repeat(1_000_000)));
  const base = await serve(t, (request, response) => {
    if (request.url === '/bomb') {
      response.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
      response.end(bomb);
    } else if (request.url === '/pdf') {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end('%PDF-1.7 ...');
    } else {
      response.writeHead(200, { 'content-type': 'image/png' });
      response.end('png');
    }
  });
  await assert.rejects(fetchText(`${base}/bomb`, { retries: 0 }), /larger than/);
  await assert.rejects(fetchText(`${base}/pdf`, { retries: 0 }), /PDF/);
  await assert.rejects(fetchText(`${base}/png`, { retries: 0 }), /Not a text page/);
});

test('page text is spaced between blocks and quick on a big flat page', () => {
  assert.equal(pageTextFromHtml('<div>2026</div><p>Applications<br>open</p>'), '2026 Applications open');
  const started = Date.now();
  pageTextFromHtml('<p>x</p>'.repeat(260_000));
  assert.ok(Date.now() - started < 6000);
});

test('a page that was being read when a run died is left alone next time', async (t) => {
  const marker = join(temp(t), 'reading.json');
  let requests = 0;
  const base = await serve(t, (request, response) => {
    requests += 1;
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end('<p>fine</p>');
  });
  writeFileSync(marker, JSON.stringify({ reading: [`${base}/crashed`] }));
  await assert.rejects(fetchPageText(`${base}/crashed`, { marker }), /Skipped/);
  assert.equal(await fetchPageText(`${base}/ok`, { marker }), 'fine');
  assert.equal(requests, 1);
  assert.deepEqual(JSON.parse(readFileSync(marker, 'utf8')).reading, []);
});

test('posts for school students are read even without a word like "apply"', () => {
  const score = (title, summary = '', source = {}) => triage({ title, summary }, source, { now: NOW }).score;
  for (const title of [
    'SALTO Youth4Democracy Training Course', 'Can Sat 2026/2027 - międzynarodowe wyzwanie', 'Projekt dla planety: jesteś uczniem, zawalcz o 10 tys. dolarów',
    'Masz głowę do biznesu? Podejmij wyzwanie!', 'Teens in AI Global AI Techathon 2027', 'Rejestracja do XXXIV OI', 'Formularz rejestracyjny na IVOAI',
    'Letnia Szkoła Fizyki dla licealistów', 'Zawody matematyczne Náboj dla uczniów', 'Набор учащихся старших классов',
  ]) assert.ok(score(title) >= 0, title);
  assert.ok(score('Taiyaki', "gamedev for 75 hours & we'll take ya to japan", { audience: 'high-school' }) > -10);
  assert.ok(score('Zajęcia dla uczniów liceum') <= 0, 'waits behind the clear ones');
  assert.ok(score('Zajęcia dla uczniów liceum') >= 0);
  assert.equal(score('Komunikat dotyczący godzin pracy'), -10);
  assert.equal(score('SAT Vocabulary', '', { audience: 'high-school' }), -10);
});

test('what an older version skipped or grouped is looked at again, AI readings are kept', (t) => {
  const file = join(temp(t), 'judged.json');
  writeFileSync(file, JSON.stringify({ version: 2, items: { a: ['2026-12-01', 'ai'], b: ['2026-12-01', 'skip'], c: ['2026-12-01', 'repost'], d: ['2026-12-01', 'rule'] } }));
  assert.ok(JUDGE_VERSION > 2);
  assert.deepEqual(Object.keys(loadJudged(file)), ['a']);
});

test('doubtful posts go to the AI after the clear ones instead of being rejected', async () => {
  const posts = [
    // Read as PhD-only because of the mentor, and as online-only although it is a contest.
    post('yri', 'YRI Global Essay Competition 2027', 'Школьники 8–12 классов со всего мира. Приз: работа с ментором-PhD. Free.'),
    post('euro', 'Weź udział w konkursie programu Euroscola 2027!'),
    post('wio', 'Rekrutacja do Wioski Olimpijskiej 2026'),
    post('art', 'ARTEFFECT Student Art Competition 2027'),
    post('earth', 'The Earth Prize competition for teenagers, held entirely online'),
    post('clear', 'Free physics camp for high school students 2027'),
  ];
  const asked = [];
  const review = async (items) => {
    asked.push(...items.map((item) => item.id));
    const answers = new Map();
    answers.limited = true;
    return answers;
  };
  const result = await judgePosts(posts, { profile: PROFILE, now: NOW }, { fetchPageText: async () => '', review });
  assert.deepEqual([...asked].sort(), posts.map((item) => item.id).sort());
  const doubtful = result.verdicts.waiting.map((item) => item.triage.doubtful);
  assert.deepEqual(doubtful, [...doubtful].sort(), 'clear ones first');
});

test('the queue keeps doubtful posts behind clear ones', (t) => {
  const file = join(temp(t), 'queue.json');
  saveQueue([{ ...post('a', 'A'), triage: { score: 9, doubtful: true } }, { ...post('b', 'B'), triage: { score: 1, doubtful: false } }], NOW, file);
  assert.deepEqual(loadQueue(file).map((item) => item.id), ['b', 'a']);
});

test('school years and liceum classes are not read as "for others"', () => {
  const list = { catalogue: true, audience: 'high-school', type: 'markdown' };
  const reason = (title, summary = '') => triage({ title, summary }, list, { now: NOW }).reason;
  assert.equal(reason('R.A. Butler Prize (Trinity College Cambridge and POLIS)', 'Who can apply: Students in Year 12 or the Lower 6th, including students outside the UK · Where: Online'), null);
  assert.equal(reason('Gould Prize for Essays in English Literature', 'Who can apply: Students in Year 12 or Lower 6th · Where: Open worldwide · open to international students'), null);
  assert.equal(reason('CUHK Summer Institute (Pre-University)', 'Who can apply: Students aged 16 or over, mainly Secondary 5 / Grade 11 / Year 12 or equivalent · Where: Hong Kong'), null);
  assert.equal(reason('Obóz naukowy dla uczniów klas I-III liceów ogólnokształcących'), null);
  assert.equal(reason('Konkurs fizyczny dla uczniów klas 1-3 LO'), null);
  assert.equal(reason('Science Fair', 'Who can apply: Year 12 students at UK schools · Where: London'), 'for other countries');
});

test('a long catalogue is read to the end, and a cut is reported', async (t) => {
  const rows = Array.from({ length: 120 }, (_, n) => `<a href="/c/${n}">Competition number ${n} for students</a>`).join('');
  const source = { id: 'c', name: 'C', type: 'html', url: 'https://example.org/', linkPattern: '/c/' };
  assert.equal(parseHtml(rows, source).length, 120);
  const base = await serve(t, (request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(rows);
  });
  const result = await fetchSource({ ...source, url: base, maxItems: 100 });
  assert.equal(result.items.length, 100);
  assert.equal(result.truncated, 20);
});

test('Polish listings that share only generic words stay apart', () => {
  assert.equal(similarTitles('Konkurs dla uczniów szkół ponadpodstawowych', 'Konkurs matematyczny dla uczniów szkół ponadpodstawowych'), false);
  assert.equal(similarTitles('Letnia szkoła dla licealistów', 'Letnia szkoła fizyki dla licealistów'), false);
  assert.equal(similarTitles('Letnia szkoła fizyki dla licealistów', 'Letnia szkoła fizyki dla licealistów 2027'), true);
});

const noAnswer = async () => Object.assign(new Map(), { limited: true });

test('a second keyword pass does not bring back a row the full page ruled out', async () => {
  const store = { items: {} };
  const camp = post('k', 'Fully funded summer program for high school students 2027', 'The program is fully funded. No application fee. Apply by 1 March 2027.');
  const first = await judgePosts([camp], { now: NOW }, { fetchPageText: async () => '', review: noAnswer });
  updateStore(store, first.classified, NOW);
  store.items.k.dropped = 'A fee on the full page';
  store.items.k.deadline = '2027-02-01';
  const second = await judgePosts([], { queue: first.verdicts.waiting, now: NOW }, { fetchPageText: async () => '', review: noAnswer });
  updateStore(store, second.classified, NOW);
  assert.equal(store.items.k.dropped, 'A fee on the full page');
  assert.equal(store.items.k.deadline, '2027-02-01');
});

test('a post still in its feed keeps the tries of its queued copy', async () => {
  const review = async () => new Map([['someone-else', {}]]);
  let queue = [];
  for (const night of [1, 2, 3]) {
    const fresh = post('z', 'Odd competition for high school students');
    const result = await judgePosts([fresh], { queue, now: NOW }, { fetchPageText: async () => '', review });
    queue = result.verdicts.waiting;
    assert.equal(queue[0]?.tries, night < 3 ? night : undefined);
  }
});

test('a cookie wall is not stored as the page', async () => {
  const seen = [];
  const review = async (items) => {
    seen.push(...items);
    return noAnswer();
  };
  const wall = `We use cookies to improve your visit. ${'Manage your settings. '.repeat(12)}`;
  await judgePosts([post('w', 'Free physics camp for high school students 2027')], { now: NOW }, { fetchPageText: async () => wall, review });
  assert.equal(seen[0].pageText, undefined);
  assert.equal(seen[0].pageCheckedAt, undefined);
});
