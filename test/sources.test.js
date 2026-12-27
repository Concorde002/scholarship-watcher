import test from 'node:test';
import assert from 'node:assert/strict';
import { officialLinkFromHtml, parseMarkdownList, parseRss, parseSitemap, parseTelegram } from '../src/fetch-sources.js';
import { triage } from '../src/triage.js';
import { similarTitles } from '../src/util.js';

const now = new Date('2026-12-27T10:00:00');
const list = { id: 'list', name: 'List', type: 'markdown', audience: 'high-school', catalogue: true };

test('markdown lists give one item per heading with its own link and date', () => {
  const items = parseMarkdownList(`# New (2)\n\n## Europe\n\n### Physics Camp\n\n- **Type:** summer programs · **Value:** Free\n- **Deadline:** Mar 15, 2027\n- **Who can apply:** Students aged 15 to 18 worldwide\n- **Link:** https://example.org/camp\n\n### Essay Prize\n\n- **Deadline:** Apr 1, 2027\n- **Link:** https://example.org/essay\n`, list);
  assert.deepEqual(items.map((item) => item.title), ['Physics Camp', 'Essay Prize']);
  assert.equal(items[0].url, 'https://example.org/camp');
  assert.match(items[0].edition, /Mar 15, 2027/);
});

test('sitemaps turn addresses into names, newest first', () => {
  const items = parseSitemap('<urlset><url><loc>https://x.org/grants/old-camp-2026</loc><lastmod>2026-01-01</lastmod></url><url><loc>https://x.org/grants/new-camp-2027</loc><lastmod>2026-12-01</lastmod></url><url><loc>https://x.org/about</loc></url></urlset>', { ...list, type: 'sitemap', linkPattern: '/grants/' });
  assert.deepEqual(items.map((item) => item.title), ['New camp 2027', 'Old camp 2026']);
});

test('a feed whose items all link to the feed keeps every item', () => {
  const rows = [1, 2, 3, 4, 5].map((n) => `<item><title>Programme number ${n}</title><link>https://x.org/feed</link><guid>https://x.org/item/${n}</guid></item>`).join('');
  assert.equal(parseRss(`<rss><channel>${rows}</channel></rss>`, list).length, 5);
});

test('telegram headlines stop at the line break', () => {
  const html = '<div class="tgme_widget_message" data-post="chan/5"><div class="tgme_widget_message_text">Essay contest for school students<br/>Prize: a trip to Geneva <a href="https://prize.org/apply">apply</a></div><time datetime="2026-12-20T10:00:00+00:00"></time></div>';
  const [item] = parseTelegram(html, { id: 'tg', name: 'TG', type: 'telegram', channel: 'chan' });
  assert.equal(item.title, 'Essay contest for school students');
  assert.equal(item.applyUrl, 'https://prize.org/apply');
});

test('the official page is found behind an article, not the share buttons', () => {
  const html = '<article><a href="https://facebook.com/sharer">Share</a><a href="https://official.org/apply">Official website</a></article>';
  assert.equal(officialLinkFromHtml(html, 'https://blog.example/post'), 'https://official.org/apply');
  const page = '<div class="cookie-bar"><a href="https://www.google.com/policies/technologies/cookies/">Learn more</a></div><footer><a href="https://studio.example">Website by Studio</a></footer>';
  assert.equal(officialLinkFromHtml(page, 'https://college.example/essay'), null);
  assert.equal(officialLinkFromHtml(`${page}<p><a href="https://studio.example">Website by Studio</a> <a href="https://real.org/">Website</a></p>`, 'https://college.example/essay'), 'https://real.org/');
});

test('triage keeps what this reader can enter and skips what is plainly for others', () => {
  const score = (title, summary = '', source = {}, extra = {}) => triage({ title, summary, ...extra }, source, { now }).score;
  assert.ok(score('Международный конкурс эссе для школьников') > 0);
  assert.ok(score('Літня програма для старшокласників: подати заявку') > 0);
  assert.ok(score('Juniper Institute for Young Writers 2027', '', list) >= 0, 'catalogue rows need no keyword');
  assert.ok(score('Science Fair', 'Who can apply: US citizens in grades 9-12. Where: Texas', list) < 0);
  assert.ok(score('Summer lab', 'Who can apply: Students enrolled in secondary schools in Brazil. Where: Sao Paulo', list) < 0);
  assert.ok(score('Summer lab', 'Who can apply: High school students worldwide; US citizenship not required. Where: Boston', list) > 0);
  assert.ok(score('Boarding school, International Scholarship', 'Who: Year 12 / Sixth Form, UK', list) > 0);
  assert.ok(score('Konkurs plastyczny dla uczniów klas 1-3') < 0);
  assert.ok(score('Konkurs dla uczniów szkół podstawowych i ponadpodstawowych') > 0);
  assert.ok(score('Wyniki II etapu olimpiady fizycznej') < 0);
  assert.ok(score('Essay contest for high school students', '', {}, { publishedAt: '2026-05-01T00:00:00Z' }) < 0);
});

test('comparing headlines stays fast with thousands of posts', () => {
  const titles = Array.from({ length: 2000 }, (_, n) => `Summer science programme ${n} for students in place ${n % 97}`);
  const started = Date.now();
  let same = 0;
  for (const left of titles.slice(0, 300)) for (const right of titles) if (similarTitles(left, right)) same += 1;
  assert.ok(same >= 300);
  assert.ok(Date.now() - started < 3000);
});
