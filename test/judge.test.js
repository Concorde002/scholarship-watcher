import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, isOpenLane, mergeVerdict } from '../src/analyze.js';
import { isLimitError } from '../src/llm.js';
import { judgePosts } from '../src/judge.js';
import { matchItem } from '../src/match.js';
import { normalizeProfile } from '../src/profile.js';
import { fetchAllSources, parseJson, parseTelegram, unwrapRedirect } from '../src/fetch-sources.js';
import { groupReposts, judgeKey, markJudged, triage } from '../src/triage.js';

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
const post = (id, title, summary = '') => ({ id, title, summary, url: `https://example.org/${id}`, sourceId: 's', sourceName: 'S', sourceType: 'rss', publishedAt: '2026-12-20T00:00:00Z' });
const verdict = (extra = {}) => ({
  fullyFunded: false, applicationFee: false, kind: 'competition', freeToEnter: true, highSchool: true, prize: 'EUR 5,000 and a trip to CERN', tldr: 'Design an experiment and run it at CERN.',
  deadline: '2027-03-12', opensOn: null, eventDates: null, location: 'Geneva', category: 'Competition', under18: true, ageRange: '16-19', minAge: 16, maxAge: 19, programStart: null, format: 'online',
  eligibleCountries: ['any'], excludedCountries: null, educationLevels: ['high-school'], renown: 3, confidence: 0.9, reason: 'Free contest', ...extra,
});

test('a free contest for school students gets in without the words "fully funded"', () => {
  const item = mergeVerdict(classify(post('a', 'Physics contest for high school students'), { now: NOW }), verdict());
  assert.equal(item.status, 'accepted');
  assert.equal(item.lane, 'open');
  const match = matchItem(item, PROFILE, { now: NOW });
  assert.equal(match.verdict, 'eligible');
  assert.equal(match.checks.funding.text, 'Free · EUR 5,000 and a trip to CERN');
  assert.equal(match.checks.format.text, 'You enter from home');
});

test('fees, news, adults-only and online courses stay out', () => {
  assert.equal(isOpenLane(verdict({ applicationFee: true })), false);
  assert.equal(isOpenLane(verdict({ kind: 'news' })), false);
  assert.equal(isOpenLane(verdict({ kind: 'course' })), false);
  assert.equal(isOpenLane(verdict({ highSchool: null })), false);
  assert.equal(isOpenLane(verdict({ kind: 'camp', freeToEnter: null })), false, 'a camp must say it is free');
  assert.equal(mergeVerdict(post('n', 'x'), verdict({ fullyFunded: true, kind: 'news' })).status, 'rejected');
});

test('an online contest with nothing to win is not worth a row', () => {
  const item = mergeVerdict(classify(post('b', 'Quiz for teens'), { now: NOW }), verdict({ prize: null, renown: 0 }));
  assert.equal(matchItem(item, PROFILE, { now: NOW }).verdict, 'ineligible');
});

test('triage puts school students first, in English and Polish', () => {
  const school = triage(post('1', 'Konkurs dla uczniów szkół ponadpodstawowych: nagroda wyjazd do CERN'));
  const camp = triage(post('2', 'Free summer camp for high school students 2027'));
  const phd = triage(post('3', 'Fully Funded PhD Scholarship in Sweden'));
  const noise = triage(post('4', 'Weather in Warsaw this weekend'));
  assert.ok(school.score >= 4 && camp.score >= 4);
  assert.ok(phd.score < 0);
  assert.equal(noise.score, -10);
});

test('every post ends up judged or waiting, and is never judged twice', async () => {
  const posts = [
    post('c1', 'Free physics camp for high school students 2027'),
    post('c2', 'Essay contest for high school students with EUR 1,000 prize'),
    post('c3', 'Olympiad for secondary school students in Hungary'),
    post('u1', 'Fully Funded PhD Scholarship in Sweden'),
    post('x1', 'Weather in Warsaw this weekend'),
  ];
  const asked = [];
  const deps = {
    fetchPageText: async () => 'page text '.repeat(40),
    review: async (items) => {
      asked.push(...items.map((item) => item.id));
      return new Map(items.map((item) => [item.id, verdict()]));
    },
  };
  const first = await judgePosts(posts, { profile: PROFILE, now: NOW, llmLimit: 2 }, deps);
  const { verdicts } = first;
  assert.equal(verdicts.reviewed.length, 2);
  assert.equal(verdicts.waiting.length, 1, 'over the limit waits');
  assert.equal(verdicts.skipped.length + verdicts.ruled.length + verdicts.reposts.length + verdicts.reviewed.length + verdicts.waiting.length, posts.length);

  const judged = {};
  for (const group of ['skipped', 'ruled', 'reviewed', 'reposts']) markJudged(judged, verdicts[group], group, NOW);
  const second = await judgePosts(posts, { queue: verdicts.waiting, judged, profile: PROFILE, now: NOW, llmLimit: 2 }, deps);
  assert.equal(second.stats.new, 1);
  assert.equal(new Set(asked).size, asked.length, 'no post was sent to the AI twice');
  assert.equal(second.verdicts.waiting.length, 0);
});

test('when the AI is down posts wait instead of being forgotten', async () => {
  const result = await judgePosts([post('c1', 'Fully funded summer school for high school students')], { profile: PROFILE, now: NOW }, { fetchPageText: async () => '', review: async () => new Map() });
  assert.equal(result.stats.aiDown, true);
  assert.equal(result.verdicts.waiting.length, 1);
  assert.equal(result.classified.filter((item) => item.status === 'accepted').length, 1, 'keyword verdict used meanwhile');
});

test('news about a tracked program triggers a page check instead of a new row', async () => {
  const catalog = [{ id: 'yygs', name: 'Yale Young Global Scholars', aliases: ['YYGS'] }];
  const result = await judgePosts([post('y', 'Yale Young Global Scholars 2028 applications open')], { catalog, profile: PROFILE, now: NOW }, { fetchPageText: async () => '', review: async () => new Map() });
  assert.deepEqual([...result.mentions.keys()], ['yygs']);
  assert.equal(result.stats.reviewed, 0);
});

test('a new headline on the same address is a new post', () => {
  const a = post('p', 'Summer camp 2027');
  assert.notEqual(judgeKey(a), judgeKey({ ...a, title: 'Summer camp 2028' }));
  assert.equal(groupReposts([post('1', 'Global Youth Science Forum in Prague 2027'), post('2', 'Global Youth Science Forum in Prague 2027 (fully funded)')]).reposts.length, 1);
});

test('telegram posts keep the link they point to; search trackers are unwrapped', () => {
  const html = `<div class="tgme_widget_message" data-post="chan/5"><div class="tgme_widget_message_text">Free summer camp for teens in Norway<br>Apply: <a href="https://t.me/chan">us</a> <a href="https://camp.no/apply">here</a></div><time datetime="2026-12-20T10:00:00+00:00"></time></div>`;
  const [item] = parseTelegram(html, { id: 't', name: 'T', type: 'telegram', url: 'https://t.me/s/chan' });
  assert.equal(item.applyUrl, 'https://camp.no/apply');
  assert.equal(unwrapRedirect('http://www.bing.com/news/apiclick.aspx?ref=FexRss&url=https%3a%2f%2fexample.org%2fa&c=1'), 'https://example.org/a');
  assert.equal(unwrapRedirect('https://example.org/?url=https://evil.example'), 'https://example.org/?url=https://evil.example');
});

test('JSON sources are read through their map', () => {
  const source = { id: 'd', name: 'D', type: 'json', url: 'https://api.example.org', map: { items: 'data.list', title: 'name', url: 'slug', urlPrefix: 'https://example.org/h/', summary: ['prize', 'tags'], date: 'at' } };
  const items = parseJson(JSON.stringify({ data: { list: [{ name: 'Hack for teens', slug: 'teens', prize: '$500', tags: [{ name: 'AI' }], at: '2026-12-01' }] } }), source);
  assert.equal(items[0].url, 'https://example.org/h/teens');
  assert.equal(items[0].summary, '$500 · AI');
  assert.throws(() => parseJson('{"other":1}', source), /No list/);
});

test('one request at a time per site, results in the original order', async () => {
  const active = new Map();
  let peak = 0;
  const sources = ['a', 'b', 'a', 'c', 'a'].map((site, index) => ({ id: `${site}${index}`, type: 'rss', url: `https://${site}.example/feed${index}` }));
  const results = await fetchAllSources(sources, {
    gapMs: 1,
    fetchOne: async (source) => {
      const site = new URL(source.url).hostname;
      active.set(site, (active.get(site) ?? 0) + 1);
      peak = Math.max(peak, active.get(site));
      await new Promise((resolve) => setTimeout(resolve, 5));
      active.set(site, active.get(site) - 1);
      return { source, items: [], error: null };
    },
  });
  assert.equal(peak, 1);
  assert.deepEqual(results.map((result) => result.source.id), sources.map((source) => source.id));
});

test('when the free AI allowance runs out, posts wait without losing a try', async () => {
  const posts = ['Alpha physics camp for high school students 2027', 'Beta robotics contest for high school students 2027'].map((title, index) => ({ id: `p${index}`, title, summary: `${title}. Apply now, free to enter, open worldwide.`, url: `https://example.org/${index}`, sourceId: 's', sourceName: 'S', sourceType: 'rss' }));
  const answers = new Map([['p0', { id: 'p0', kind: 'camp', highSchool: true, confidence: 0.9, tldr: 'x' }]]);
  answers.limited = true;
  const outcome = await judgePosts(posts, { sources: new Map([['s', { id: 's', audience: 'high-school' }]]) }, { fetchPageText: async () => '', review: async () => answers });
  assert.equal(outcome.stats.limited, true);
  assert.equal(outcome.verdicts.waiting.length, 1);
  assert.equal(outcome.verdicts.waiting[0].tries ?? 0, 0);
});

test('the allowance message is recognised, other errors are not', () => {
  assert.ok(isLimitError(new Error('opencode exited with 1: Error: Free usage limit reached. Connect a provider')));
  assert.ok(!isLimitError(new Error('opencode timed out after 240s')));
});

test('a contest for school students that has just closed is asked about: it may be back next year', async () => {
  const asked = [];
  const review = async (items) => {
    asked.push(...items.map((item) => item.id));
    return new Map(items.map((item) => [item.id, verdict({ callState: 'closed', nextOpens: '2099-09', deadline: '2026-11-30' })]));
  };
  const { classified, verdicts } = await judgePosts([
      post('old', 'Physics olympiad for high school students', 'Application deadline: 30 November 2026. Free entry for high school students.'),
      post('phd', 'Fully funded PhD fellowship in Sweden', 'Application deadline: 30 November 2026.'),
    ], { profile: PROFILE, now: NOW, llmLimit: 10 }, { fetchPageText: async () => '', review });
  assert.deepEqual(asked, ['old']);
  assert.equal(verdicts.ruled.some((item) => item.id === 'phd') || verdicts.skipped.some((item) => item.id === 'phd'), true);
  const kept = classified.find((item) => item.id === 'old');
  assert.deepEqual([kept.status, kept.callState, kept.deadline, kept.lastDeadline], ['accepted', 'closed', null, '2026-11-30']);
});

test('an olympiad needs no "for school students" line, and silence never undoes an earlier yes', async () => {
  const { dropRejected } = await import('../src/store.js');
  assert.equal(isOpenLane(verdict({ kind: 'olympiad', highSchool: null, educationLevels: null })), true);
  assert.equal(isOpenLane(verdict({ kind: 'olympiad', highSchool: null, educationLevels: ['undergraduate'] })), false);
  assert.equal(isOpenLane(verdict({ kind: 'olympiad', highSchool: false })), false);
  const again = (extra) => {
    const store = { items: { a: { id: 'a', lane: 'open', verifiedBy: 'opencode', dropped: null } } };
    dropRejected(store, [mergeVerdict(post('a', 'Speaking contest'), verdict(extra))]);
    return Boolean(store.items.a.dropped);
  };
  assert.equal(again({ highSchool: null }), false);
  assert.equal(again({ highSchool: false }), true);
  assert.equal(again({ applicationFee: true }), true);
  assert.equal(again({ kind: 'news' }), true);
});
