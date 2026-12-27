import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as cheerio from 'cheerio';
import { XMLParser } from 'fast-xml-parser';
import { paths } from './config.js';
import {
  canonicalUrl,
  cleanTitle,
  collapseWhitespace,
  dateKey,
  fold,
  isHttpUrl,
  mapLimit,
  sleep,
  stripHtml,
  truncate,
} from './util.js';

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 ScholarshipWatcher/1.0';

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  cdataPropName: '#cdata',
  trimValues: true,
  parseTagValue: false,
  parseAttributeValue: false,
});

/** Older Polish sites still serve ISO-8859-2 or windows-1250. */
export function decodeBody(buffer, contentType = '') {
  const head = buffer.subarray(0, 2048).toString('latin1');
  const charset = (/charset=["']?([\w-]+)/i.exec(contentType ?? '')?.[1] ?? /(?:charset|encoding)=["']?([\w-]+)/i.exec(head)?.[1] ?? 'utf-8').toLowerCase();
  try {
    return new TextDecoder(charset).decode(buffer);
  } catch {
    return buffer.toString('utf8');
  }
}

/* Running out of memory cannot be caught, so a page that is too big must never reach the parser. */
const PAGE_BYTES = 3_000_000;
/* Our own sources are chosen by hand, and some lists and sitemaps are long. */
const SOURCE_BYTES = 8_000_000;
const READABLE = /html|xml|json|text\/|rss|atom|markdown|javascript/i;

/** A refusal that trying again would not change. */
const refuse = (message) => Object.assign(new Error(message), { final: true });

/** The body, counted after decompression so that a small gzip bomb is stopped too. */
async function readBody(response, maxBytes) {
  if (!response.body) return Buffer.from(await response.arrayBuffer());
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxBytes) throw refuse(`Page larger than ${Math.round(maxBytes / 1e6)} MB`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function fetchText(url, { timeout = 18_000, retries = 1, maxBytes = PAGE_BYTES, anyBytes = false } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: {
          'user-agent': USER_AGENT,
          accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'accept-language': 'en',
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeout),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const type = response.headers.get('content-type') ?? '';
      if (type && !READABLE.test(type) && !(anyBytes && /octet-stream/i.test(type))) {
        await response.body?.cancel();
        throw refuse(`Not a text page (${type.split(';')[0]})`);
      }
      const body = await readBody(response, maxBytes);
      if (body.subarray(0, 5).toString('latin1') === '%PDF-') throw refuse('Not a text page (PDF)');
      return decodeBody(body, type);
    } catch (error) {
      lastError = error;
      if (error.final) break;
      if (attempt < retries) await sleep(1200);
    }
  }
  throw lastError;
}

function textOf(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(textOf).join(' ');
  if (typeof value === 'object') {
    return textOf(value['#cdata'] ?? value['#text'] ?? value.value ?? '');
  }
  return '';
}

function atomLink(node) {
  if (!node) return '';
  const links = Array.isArray(node) ? node : [node];
  const usable = links.filter((link) => link && typeof link === 'object');
  const alternate = usable.find((link) => !link['@_rel'] || link['@_rel'] === 'alternate');
  const chosen = alternate ?? usable[0];
  return textOf(chosen?.['@_href'] ?? chosen?.['#text'] ?? '');
}

function firstNonEmpty(...values) {
  for (const value of values) {
    const text = textOf(value);
    if (text.trim()) return text;
  }
  return '';
}

function toIsoDate(value) {
  const text = textOf(value).trim();
  if (!text) return null;
  const parsed = Date.parse(text);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

/** Search feeds link through a tracker ("bing.com/news/apiclick.aspx?url=..."): keep the real address. */
export function unwrapRedirect(raw) {
  try {
    const url = new URL(String(raw));
    if (/(^|\.)(?:bing\.com|google\.com|duckduckgo\.com)$/.test(url.hostname)) {
      const target = url.searchParams.get('url') ?? url.searchParams.get('uddg') ?? (url.pathname === '/url' ? url.searchParams.get('q') : null);
      if (target && /^https?:\/\//.test(target)) return target;
    }
  } catch {
    // relative or malformed: canonicalUrl() deals with it
  }
  return raw;
}

function normalizeItem({ title, url, summary, publishedAt, source, edition = null }) {
  const clean = truncate(cleanTitle(title), 200);
  if (!clean) return null;
  const absoluteUrl = canonicalUrl(unwrapRedirect(url), source.url);
  if (!isHttpUrl(absoluteUrl)) return null;
  return {
    id: null,
    title: clean,
    url: absoluteUrl,
    summary: truncate(stripHtml(summary), 1200),
    publishedAt: publishedAt || null,
    sourceId: source.id,
    sourceName: source.name,
    sourceType: source.type,
    fetchedAt: new Date().toISOString(),
    // Lists that update a row in place: a new date or status makes it news again.
    ...(edition ? { edition: truncate(edition, 120) } : {}),
  };
}

export function parseRss(xml, source) {
  const document = xmlParser.parse(xml);
  const root = document.rss?.channel ?? document.feed ?? document['rdf:RDF'];
  if (!root) throw new Error('Not a recognized RSS/Atom feed');

  const rawItems = root.item ?? root.entry ?? [];
  const items = Array.isArray(rawItems) ? rawItems : [rawItems];
  const normalized = [];

  // Some feeds give every item the address of the feed itself; then only the guid tells them apart.
  const linkOf = (entry) => (typeof entry.link === 'string' ? entry.link : atomLink(entry.link) || firstNonEmpty(entry.guid, entry.id));
  const links = items.map(linkOf);
  const sameLink = items.length > 3 && new Set(links).size === 1;

  for (const entry of items) {
    const link = sameLink ? firstNonEmpty(entry.guid, entry.id) : linkOf(entry);
    const summary = firstNonEmpty(
      entry['content:encoded'],
      entry.content,
      entry.description,
      entry.summary,
    );
    const item = normalizeItem({
      title: firstNonEmpty(entry.title),
      url: link,
      summary,
      publishedAt: toIsoDate(entry.pubDate ?? entry.published ?? entry.updated ?? entry['dc:date']),
      source,
    });
    if (item) normalized.push(item);
  }

  return capped(dedupe(normalized), source.maxItems ?? 60);
}

export function parseTelegram(html, source) {
  const $ = cheerio.load(html);
  const items = [];

  $('.tgme_widget_message').each((_, element) => {
    const node = $(element);
    const textEl = node.find('.tgme_widget_message_text').first();
    textEl.find('br').replaceWith('\n');
    const text = collapseWhitespace(textEl.text());
    if (text.length < 20) return;

    const post = node.attr('data-post');
    const url = post ? `https://t.me/${post}` : source.url;
    const lines = textEl
      .text()
      .split('\n')
      .map((line) => collapseWhitespace(line))
      .filter((line) => line.length > 12);
    const title = truncate(lines[0] ?? text, 240);
    const publishedAt = toIsoDate(node.find('time').attr('datetime'));

    const item = normalizeItem({ title, url, summary: text, publishedAt, source });
    if (!item) return;
    // The post itself is a teaser: remember the page it points to.
    item.applyUrl =
      textEl
        .find('a[href]')
        .map((_index, link) => $(link).attr('href'))
        .get()
        .find((href) => /^https?:\/\//.test(href) && !/\/\/(?:www\.)?(?:t\.me|telegram\.(?:me|org)|instagram\.com|facebook\.com|chat\.whatsapp\.com|wa\.me|youtube\.com|youtu\.be|tiktok\.com|x\.com|twitter\.com)\b/i.test(href)) ?? null;
    items.push(item);
  });

  return capped(dedupe(items), source.maxItems ?? 40);
}

export function parseHtml(html, source) {
  const $ = cheerio.load(html);
  const pattern = source.linkPattern ? new RegExp(source.linkPattern, 'i') : null;
  const exclude = source.excludePattern ? new RegExp(source.excludePattern, 'i') : null;
  const titleMin = source.titleMin ?? 20;
  const titleMax = source.titleMax ?? 240;
  const items = [];
  const seen = new Set();

  $('a[href]').each((_, element) => {
    const anchor = $(element);
    const href = anchor.attr('href');
    if (!href || href.startsWith('#') || href.startsWith('mailto:')) return;

    let absolute;
    try {
      absolute = new URL(href, source.url).href;
    } catch {
      return;
    }
    if (exclude && exclude.test(absolute)) return;
    if (pattern && !pattern.test(absolute)) return;
    if (!pattern && !/conference|summit|fellow|scholarship|grant|program|opportunit/i.test(absolute)) {
      return;
    }

    // Whole cards are often one link: the heading inside it is the title.
    const heading = collapseWhitespace(anchor.find('h1, h2, h3, h4, h5').first().text());
    const title = truncate(heading.length >= 8 ? heading : collapseWhitespace(anchor.text()), titleMax);
    if (title.length < (heading.length >= 8 ? 8 : titleMin)) return;

    const url = canonicalUrl(absolute);
    if (seen.has(url)) return;
    seen.add(url);

    const parentText = collapseWhitespace((heading.length >= 8 ? anchor : anchor.closest('article, li, div').first()).text());
    const summary = parentText.length > title.length ? parentText.slice(0, 700) : '';

    const item = normalizeItem({ title, url, summary, publishedAt: null, source });
    if (item) items.push(item);
  });

  // A link pattern already limits what is taken; 40 cut alphabetical catalogues off at "J".
  return capped(items, source.maxItems ?? (pattern ? 500 : 40));
}

function pathValue(object, path) {
  return String(path ?? '')
    .split('.')
    .filter(Boolean)
    .reduce((value, key) => (value === null || value === undefined ? undefined : value[key]), object);
}

/**
 * JSON APIs. The source says where things are:
 *   { "items": "hackathons", "title": "title", "url": "url", "summary": ["themes", "prize"], "date": "start_date" }
 * `items` may be empty when the response itself is the list.
 */
export function parseJson(text, source) {
  const data = JSON.parse(text);
  const map = source.map ?? {};
  const list = map.items ? pathValue(data, map.items) : data;
  const rows = Array.isArray(list) ? list : list && typeof list === 'object' ? Object.values(list) : [];
  if (!rows.length && !Array.isArray(list)) throw new Error(`No list at "${map.items ?? ''}"`);
  const plain = (value) =>
    Array.isArray(value) ? value.map(plain).filter(Boolean).join(', ') : value && typeof value === 'object' ? plain(value.name ?? value.title ?? '') : String(value ?? '');
  // `where` keeps rows by field value: { "status": ["open", "soon"] }.
  const wanted = Object.entries(map.where ?? {});
  const keep = (row) => wanted.every(([path, values]) => [].concat(values).map(String).includes(String(pathValue(row, path))));
  // A path may carry a label for the reader: "Deadline: x.en.d".
  const field = (row, path) => {
    const [, label, key] = String(path).match(/^(?:([^:]+):\s*)?(\S+)$/) ?? [null, null, path];
    const value = plain(pathValue(row, key));
    return value ? `${label ? `${label}: ` : ''}${value}` : '';
  };
  const join = (row, paths, glue) => [].concat(paths ?? []).map((path) => field(row, path)).filter(Boolean).join(glue);
  return capped(dedupe(
    rows
      .filter((row) => row && typeof row === 'object' && keep(row))
      .map((row) =>
        normalizeItem({
          title: plain(pathValue(row, map.title ?? 'title')),
          url: `${map.urlPrefix ?? ''}${plain(pathValue(row, map.url ?? 'url'))}`,
          summary: join(row, map.summary ?? 'description', ' · '),
          publishedAt: toIsoDate(pathValue(row, map.date ?? 'date')),
          edition: join(row, map.edition, '|'),
          source,
        }),
      )
      .filter(Boolean),
  ), source.maxItems ?? 60);
}

/** Lists kept as Markdown: "### Name", then "- **Deadline:** …" lines and a link. */
export function parseMarkdownList(text, source) {
  const items = [];
  for (const block of String(text).split(/^###\s+/m).slice(1)) {
    const [title, ...rest] = block.split(/^##\s/m)[0].split('\n');
    const body = rest.join('\n').trim();
    const url = body.match(/https?:\/\/[^\s)>\]]+/)?.[0];
    if (!url) continue;
    const item = normalizeItem({
      title,
      url,
      summary: body.replace(/\*\*/g, '').replace(/^- /gm, ''),
      publishedAt: null,
      edition: body.match(/deadline:?\*{0,2}:?\s*(.+)/i)?.[1] ?? null,
      source,
    });
    if (item) items.push(item);
  }
  if (!items.length) throw new Error('No "### Name" entries found');
  return capped(dedupe(items), source.maxItems ?? 60);
}

/** Sites that only build their list with scripts still publish a sitemap. */
export function parseSitemap(xml, source) {
  const pattern = source.linkPattern ? new RegExp(source.linkPattern, 'i') : null;
  const items = [];
  for (const [, block] of String(xml).matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const url = block.match(/<loc>\s*([^<\s]+)\s*<\/loc>/)?.[1];
    if (!url || (pattern && !pattern.test(url))) continue;
    const slug = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).at(-1) ?? '');
    const title = slug.replace(/(?:_[a-z]{2})?(?:\.html?)?$/, '').replace(/[-_]+/g, ' ').trim();
    const item = normalizeItem({ title: title.charAt(0).toUpperCase() + title.slice(1), url, summary: '', publishedAt: toIsoDate(block.match(/<lastmod>\s*([^<\s]+)/)?.[1]), source });
    if (item) items.push(item);
  }
  items.sort((a, b) => String(b.publishedAt ?? '').localeCompare(String(a.publishedAt ?? '')));
  return capped(dedupe(items), source.maxItems ?? 40);
}

/** The first `max` rows, remembering how many were left out so it can be reported. */
function capped(items, max) {
  return Object.defineProperty(items.slice(0, max), 'cut', { value: Math.max(0, items.length - max) });
}

function dedupe(items) {
  const seen = new Set();
  return items.filter((item) => {
    if (!item?.url || seen.has(item.url)) return false;
    seen.add(item.url);
    return true;
  });
}

export async function fetchSource(source) {
  const started = Date.now();
  const read = (url) => fetchText(url, { maxBytes: SOURCE_BYTES, anyBytes: true });
  try {
    let items;
    if (source.type === 'rss') {
      const xml = await read(source.url);
      items = parseRss(xml, source);
    } else if (source.type === 'telegram') {
      const html = await read(`https://t.me/s/${source.channel}`);
      items = parseTelegram(html, { ...source, url: `https://t.me/s/${source.channel}` });
    } else if (source.type === 'html') {
      const html = await read(source.url);
      items = parseHtml(html, source);
    } else if (source.type === 'json') {
      items = parseJson(await read(source.url), source);
    } else if (source.type === 'markdown') {
      items = parseMarkdownList(await read(source.url), source);
    } else if (source.type === 'sitemap') {
      items = parseSitemap(await read(source.url), source);
    } else if (source.type === 'instagram') {
      const { fetchInstagramProfile } = await import('./instagram.js');
      const posts = await fetchInstagramProfile(source);
      items = posts
        .map((post) => {
          const item = normalizeItem({
            title: post.title,
            url: post.url,
            summary: post.summary,
            publishedAt: post.publishedAt,
            source,
          });
          if (item) item.applyUrl = post.applyUrl ?? null;
          return item;
        })
        .filter(Boolean);
    } else {
      throw new Error(`Unknown source type: ${source.type}`);
    }

    const truncated = items.cut ?? 0;
    if (source.requiredKeyword) {
      const keyword = new RegExp(source.requiredKeyword, 'i');
      items = items.filter((item) => keyword.test(fold(`${item.title} ${item.summary}`)));
    }

    return { source, items, truncated, error: null, ms: Date.now() - started };
  } catch (error) {
    return { source, items: [], error: error.message, ms: Date.now() - started };
  }
}

/**
 * Fetch every source, several sites at once but one request at a time per
 * site, so forty searches on one engine do not look like an attack.
 */
export async function fetchAllSources(sources, { sites = 10, gapMs = 700, fetchOne = fetchSource } = {}) {
  const groups = new Map();
  sources.forEach((source, index) => {
    let site = source.type;
    try {
      site = source.type === 'telegram' ? 't.me' : new URL(source.url).hostname.replace(/^www\./, '');
    } catch {
      // keep the type as the group
    }
    if (!groups.has(site)) groups.set(site, []);
    groups.get(site).push({ source, index });
  });
  const results = new Array(sources.length);
  // Longest queues first, so the run is not left waiting for one site at the end.
  const queues = [...groups.values()].sort((a, b) => b.length - a.length);
  await mapLimit(queues, sites, async (queue) => {
    for (const [position, { source, index }] of queue.entries()) {
      if (position) await sleep(source.gapMs ?? gapMs);
      results[index] = await fetchOne(source);
    }
  });
  return results;
}

const BLOCK_TAG = /<\/?(?:p|div|li|ul|ol|tr|td|th|dt|dd|h[1-6]|section|article|br|hr|button|a|option|label)(?=[\s/>])/gi;

/** Sentences hidden in a script-rendered page's embedded data, so it is not read as empty. */
function embeddedText($) {
  const parts = [
    $('title').first().text(),
    $('meta[name="description"]').attr('content'),
    $('meta[property="og:description"]').attr('content'),
  ];
  $('script[type="application/json"], script[type="application/ld+json"], script#__NEXT_DATA__').each((_, element) => {
    for (const match of $(element).text().matchAll(/"((?:[^"\\]|\\.){25,900})"/g)) {
      const value = match[1].replace(/\\u([0-9a-f]{4})/gi, (_all, hex) => String.fromCharCode(Number.parseInt(hex, 16))).replace(/\\[nrt]/g, ' ').replace(/\\(.)/g, '$1');
      if (value.split(/\s+/).length >= 5 && !/[{}]|function|https?:\/\/\S+$/.test(value)) parts.push(stripHtml(value));
    }
  });
  return collapseWhitespace([...new Set(parts.filter(Boolean))].join('. '));
}

/** Readable text of an HTML page: blocks separated by spaces, menus and footers dropped. */
export function pageTextFromHtml(html, { max = 9000 } = {}) {
  // "2026</p><p>Applications" must not become "2026Applications". Spaced in one pass over the
  // source: adding them element by element took half a minute on a 2 MB page.
  const $ = cheerio.load(String(html).replace(BLOCK_TAG, ' $&'));
  const embedded = embeddedText($);
  $('script, style, noscript, nav, footer, header, aside, svg, iframe, template').remove();
  const pick = (selector) => {
    const node = $(selector).first();
    return node.length ? collapseWhitespace(node.text()) : '';
  };
  const body = collapseWhitespace($('body').text());
  // <article> is often a teaser card: only trust it when it holds a real share of the page.
  let text = [pick('article'), pick('main'), body].find((candidate) => candidate.length >= 400 && candidate.length >= body.length * 0.35) ?? body;
  if (text.length < 400 && embedded.length > text.length) text = collapseWhitespace(`${text} ${embedded}`);
  return text.slice(0, max);
}

/** Pull the readable body of an article so the classifier can see fee/deadline text. */
/** On a directory page, the button that leads to the organiser's own site. */
export function officialLinkFromHtml(html, pageUrl) {
  const $ = cheerio.load(html);
  const site = (url) => new URL(url).hostname.replace(/^www\./, '').split('.').slice(-2).join('.');
  const own = site(pageUrl);
  let best = null;
  $('a[href^="http"]').each((_, element) => {
    // "Website by …" in the footer and "Learn more" in a cookie notice are not the organiser.
    if ($(element).closest('footer, [class*="cookie" i], [id*="cookie" i], [class*="consent" i], [class*="gdpr" i]').length) return;
    const text = fold(collapseWhitespace($(element).text())).toLowerCase();
    if (/^website (?:by|design|built|created|made)\b/.test(text) || /(?:cookie|privacy|\/policies\/|\/legal\/)/i.test($(element).attr('href'))) return;
    if (!/^(?:apply(?: now| here| online)?|visit (?:official )?(?:web)?site|(?:official|program|programme|competition) (?:web)?(?:site|page|link)|go to (?:official )?(?:web)?site|website|learn more(?: on official site)?|strona (?:organizatora|konkursu|internetowa)|wiecej informacji|aplikuj(?: teraz)?|formularz(?: zgloszeniowy)?)\b/.test(text)) return;
    const href = $(element).attr('href');
    try {
      if (site(href) === own || /(?:instagram|facebook|twitter|x|linkedin|youtube|whatsapp|t)\.(?:com|me)$/.test(site(href))) return;
      best ??= new URL(href).href;
    } catch {
      // not a usable address
    }
  });
  return best;
}

export const READING_FILE = join(paths.data, 'reading.json');
/* How long a page that was being read when a run died is left alone. */
const CRASH_DAYS = 3;
const guards = new Map();

/**
 * A second safeguard: note each page while it is read. A note still there at the
 * next start means that run died, and reading the same page again could stop
 * every hourly retry before the email.
 */
function pageGuard(file) {
  if (guards.has(file)) return guards.get(file);
  let saved = {};
  try {
    if (existsSync(file)) saved = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    saved = {};
  }
  const today = dateKey();
  const oldest = dateKey(new Date(Date.now() - CRASH_DAYS * 86_400_000));
  const crashed = Object.fromEntries([...Object.entries(saved.crashed ?? {}), ...(saved.reading ?? []).map((url) => [url, today])].filter(([, day]) => day > oldest));
  const reading = new Set();
  const save = () => {
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ reading: [...reading], crashed }), { mode: 0o600 });
    } catch {
      // the note is only a safeguard
    }
  };
  save();
  const guard = {
    crashed: (url) => Object.hasOwn(crashed, url),
    start: (url) => {
      reading.add(url);
      save();
    },
    done: (url) => {
      reading.delete(url);
      save();
    },
  };
  guards.set(file, guard);
  return guard;
}

export async function fetchPageText(url, { max = 9000, timeout = 20_000, onHtml = null, marker = READING_FILE } = {}) {
  const guard = pageGuard(marker);
  if (guard.crashed(url)) throw new Error('Skipped: an earlier run stopped while reading this page');
  guard.start(url);
  try {
    const html = await fetchText(url, { timeout, retries: 0 });
    onHtml?.(html);
    return pageTextFromHtml(html, { max });
  } finally {
    guard.done(url);
  }
}
