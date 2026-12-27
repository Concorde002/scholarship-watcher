import { createHash } from 'node:crypto';

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  rsquo: '’',
  lsquo: '‘',
  ldquo: '“',
  rdquo: '”',
  laquo: '«',
  raquo: '»',
  copy: '©',
  reg: '®',
  trade: '™',
};

/** Decode the handful of HTML entities that show up in feeds and titles. */
export function decodeEntities(input = '') {
  return String(input).replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]+);/gi, (match, code) => {
    if (code[0] === '#') {
      const hex = code[1] === 'x' || code[1] === 'X';
      const value = Number.parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (Number.isFinite(value) && value > 0 && value <= 0x10ffff) {
        try {
          return String.fromCodePoint(value);
        } catch {
          return match;
        }
      }
      return match;
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? match;
  });
}

/** Turn an HTML fragment into a readable single-line string. */
export function stripHtml(input = '') {
  return decodeEntities(
    String(input)
      .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

export function collapseWhitespace(input = '') {
  return String(input).replace(/\s+/g, ' ').trim();
}

/** ASCII-fold so one regex covers "września" and "wrzesnia". Same length per letter. */
export function fold(input = '') {
  return String(input)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .replace(/ß/g, 'ss');
}

export function truncate(input = '', max = 200, suffix = '…') {
  const text = collapseWhitespace(input);
  if (text.length <= max) return text;
  return text.slice(0, max - suffix.length).trimEnd() + suffix;
}

/** Remove tracking params and normalize the URL so the same post dedupes. */
export function canonicalUrl(raw, base) {
  try {
    const url = new URL(raw, base);
    url.hash = '';
    const dropExact = new Set(['fbclid', 'gclid', 'mc_cid', 'mc_eid', '_ga', 'ref', 'referrer']);
    for (const key of [...url.searchParams.keys()]) {
      const lower = key.toLowerCase();
      if (lower.startsWith('utm_') || dropExact.has(lower)) url.searchParams.delete(key);
    }
    if (url.pathname !== '/') url.pathname = url.pathname.replace(/\/+$/, '');
    url.hostname = url.hostname.toLowerCase();
    return url.href;
  } catch {
    return String(raw ?? '');
  }
}

export function sha1(input) {
  return createHash('sha1').update(String(input)).digest('hex');
}

export function itemId(url) {
  return sha1(canonicalUrl(url)).slice(0, 12);
}

/** Letters of every alphabet count: with a-z only, all Russian headlines of one year looked the same. */
function words(title) {
  return fold(decodeEntities(String(title ?? '')))
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .split(' ')
    .filter(Boolean);
}

const FINGERPRINT_SKIP = new Set('the a an and or of for to in on at with by'.split(' '));

/** Used to spot the same opportunity reposted under a different URL. */
export function fingerprint(title) {
  const normalized = words(title).filter((word) => !FINGERPRINT_SKIP.has(word)).join(' ');
  return normalized.slice(0, 110) || sha1(title).slice(0, 16);
}

/** Local calendar date key (deadlines are calendar dates, not instants). */
export function dateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Whole days from today until an ISO YYYY-MM-DD deadline (negative = past). */
export function daysUntil(deadline, now = new Date()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(deadline))) return null;
  const [y, m, d] = deadline.split('-').map(Number);
  const target = new Date(y, m - 1, d);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target - today) / 86_400_000);
}

export function formatDate(iso, { withYear = true } = {}) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    ...(withYear ? { year: 'numeric' } : {}),
  });
}

export function escapeHtml(input = '') {
  return String(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Run an async mapper with a bounded number of in-flight tasks. */
export async function mapLimit(items, limit, mapper) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await mapper(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Clean noisy feed titles that concatenate the article body onto the title. */
export function cleanTitle(input = '') {
  let text = stripHtml(input)
    .replace(/([a-z])([A-Z][a-z])/g, '$1 $2')
    .replace(/([A-Z]{2,})([A-Z][a-z])/g, '$1 $2')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(
      /^\s*(?:only\s+)?(?:last\s+)?(?:\d+\s+days?\s+left(?:\s+to\s+apply)?)\s*:?\s*/i,
      '',
    );

  const cuts = [
    /\bApplications?\s+(?:are|is)\s+(?:now\s+)?open\b/i,
    /\bApply\s+(?:here|now|for|via|online)\b/i,
    /\bApply\s*:/i,
    /\b(?:To|How\s+to)\s+Apply\b/i,
    /\bApply\s+(?:through|using)\b/i,
    /\bStudy\s+Level\s*:/i,
    /\bDegree\s+Level\s*:/i,
    /\bProgram(?:me)?\s+Dates?\s*:/i,
    /\bDuration\s*:/i,
    /(?<!Application\s)\bDeadline\s*:/i,
    /\bHost\s+Country\s*:/i,
    /\bEligible\s+Countr(?:y|ies)\s*:/i,
    /\bScholarship\s+For\s*:/i,
    /\bCountr(?:y|ies)\s*:/i,
    /\b\d+\s+days?\s+left\b/i,
    /\bStudy\s+for\b/i,
    /\s+#[A-Za-z0-9_]+/,
    /\s*(?:\(\s*)?No\s+Application\s+Fee\b/i,
    /\bLink\s*:/i,
    /\bOfficial\s+Link\s*:/i,
    /\bVisit\s*:/i,
    /\b(?:The\s+)?Scholarship\s+Covers\b/i,
    /\bOpen\s+to\s+all\s+Nationalities\b/i,
    /\bNo\s+IELTS\b/i,
    /\bBenefits?\s*:/i,
    /\bEligibility\s*:/i,
    /\b(?:Click|Read)\s+(?:here|more)\b/i,
  ];

  for (const pattern of cuts) {
    const index = text.search(pattern);
    if (index >= 20) text = text.slice(0, index);
  }

  return text
    .replace(/[\s|·•,;:-]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const TITLE_STOPWORDS = new Set(
  'a an the and or of for to in on at with by from fully funded funding sponsor sponsored scholarship scholarships fellowship fellowships program programme opportunity opportunities apply application deadline'.split(
    ' ',
  ),
);

const TOKEN_ALIASES = {
  un: ['united', 'nations'],
  eu: ['european', 'union'],
  uk: ['united', 'kingdom'],
  usa: ['united', 'states'],
  us: ['united', 'states'],
};

/* Words that hundreds of different programs share; they cannot tell two apart. */
const GENERIC_WORDS = new Set(
  ('summer winter school schools high secondary student students pupil pupils international boarding financial aid academy university college pre precollege global youth teen teens young people competition competitions contest olympiad challenge camp camps course courses open online free new annual edition registration для и в на по школьников школьники учащихся международный международная международные '
    // Polish listings share these too: "konkurs dla uczniów" is not "konkurs matematyczny dla uczniów".
    + 'konkurs konkursie olimpiada turniej dla uczniów szkół szkoły szkoła ponadpodstawowych średnich liceum liceów licealistów młodzieży letnia letni obóz program edycja na do we')
    .split(' ')
    // Folded like the titles, which turns й into и.
    .flatMap((word) => words(word)),
);

export function titleTokens(title) {
  const expanded = [];
  for (const token of words(title)) {
    if (TOKEN_ALIASES[token]) {
      expanded.push(...TOKEN_ALIASES[token]);
    } else if (token.length > 1 && !TITLE_STOPWORDS.has(token)) {
      expanded.push(token);
    }
  }
  return new Set(expanded);
}

const COUNTRY_ALIASES = {
  usa: 'us', us: 'us', 'united states': 'us', america: 'us',
  uk: 'uk', 'united kingdom': 'uk', britain: 'uk', england: 'uk', scotland: 'uk',
  canada: 'canada', germany: 'germany', france: 'france', japan: 'japan', china: 'china',
  italy: 'italy', spain: 'spain', netherlands: 'netherlands', holland: 'netherlands',
  sweden: 'sweden', norway: 'norway', denmark: 'denmark', finland: 'finland',
  switzerland: 'switzerland', austria: 'austria', belgium: 'belgium', poland: 'poland',
  portugal: 'portugal', ireland: 'ireland', australia: 'australia', 'new zealand': 'new zealand',
  'south korea': 'south korea', korea: 'south korea', singapore: 'singapore',
  malaysia: 'malaysia', india: 'india', pakistan: 'pakistan', bangladesh: 'bangladesh',
  turkey: 'turkey', egypt: 'egypt', 'south africa': 'south africa', kenya: 'kenya',
  nigeria: 'nigeria', ghana: 'ghana', uae: 'uae', dubai: 'uae', 'saudi arabia': 'saudi arabia',
  qatar: 'qatar', brazil: 'brazil', mexico: 'mexico', argentina: 'argentina', chile: 'chile',
  indonesia: 'indonesia', thailand: 'thailand', vietnam: 'vietnam', philippines: 'philippines',
  taiwan: 'taiwan', 'hong kong': 'hong kong', russia: 'russia', ukraine: 'ukraine',
  greece: 'greece', czech: 'czechia', hungary: 'hungary', romania: 'romania',
  luxembourg: 'luxembourg', iceland: 'iceland', estonia: 'estonia', latvia: 'latvia',
  lithuania: 'lithuania', croatia: 'croatia', slovenia: 'slovenia', slovakia: 'slovakia',
  bulgaria: 'bulgaria', serbia: 'serbia', morocco: 'morocco', tunisia: 'tunisia',
  algeria: 'algeria', jordan: 'jordan', lebanon: 'lebanon', israel: 'israel',
  iran: 'iran', iraq: 'iraq', armenia: 'armenia', georgia: 'georgia',
  azerbaijan: 'azerbaijan', kazakhstan: 'kazakhstan', uzbekistan: 'uzbekistan',
  mongolia: 'mongolia', nepal: 'nepal', 'sri lanka': 'sri lanka', myanmar: 'myanmar',
  cambodia: 'cambodia', laos: 'laos', brunei: 'brunei',
};

function titleCountries(title) {
  const text = ` ${String(title ?? '').toLowerCase().replace(/[^a-z]+/g, ' ').replace(/\s+/g, ' ').trim()} `;
  const found = new Set();
  for (const [alias, code] of Object.entries(COUNTRY_ALIASES)) {
    if (text.includes(` ${alias} `)) found.add(code);
  }
  return found;
}

function titleYears(title) {
  return new Set([...String(title ?? '').matchAll(/\b(20\d{2})\b/g)].map((match) => match[1]));
}

/* Every new headline is compared with thousands of others: work each one out once. */
const titleCache = new Map();
function titleFacts(title) {
  const key = String(title ?? '');
  let facts = titleCache.get(key);
  if (!facts) {
    const tokens = titleTokens(title);
    const distinct = new Set([...tokens].filter((token) => !GENERIC_WORDS.has(token) && !/^20\d\d$/.test(token)));
    facts = { countries: titleCountries(title), years: titleYears(title), tokens, distinct };
    if (titleCache.size > 20_000) titleCache.clear();
    titleCache.set(key, facts);
  }
  return facts;
}

/** The bare name: "Olimpiada Astronomiczna, 70th edition (2026/27)" → "olimpiada astronomiczna". */
export function coreName(title) {
  return words(
    String(title ?? '')
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\b(?:19|20)\d{2}(?:\s*[/–-]\s*\d{2,4})?\b/g, ' ')
      .replace(/\b(?:\d+(?:st|nd|rd|th)?|[IVXL]{2,})\.?\s+(?:annual|edition|edycja)\b|\b(?:edition|edycja)\s+(?:\d+|[IVXL]+)\b/gi, ' '),
  ).join(' ');
}

/** True when two headlines describe the same program (same tokens, or close). */
export function similarTitles(left, right) {
  const { countries: countriesA, years: yearsA, tokens: a, distinct: ownA } = titleFacts(left);
  const { countries: countriesB, years: yearsB, tokens: b, distinct: ownB } = titleFacts(right);
  if (countriesA.size && countriesB.size) {
    const shared = [...countriesA].some((country) => countriesB.has(country));
    if (!shared) return false;
  }

  if (yearsA.size && yearsB.size) {
    const sharedYear = [...yearsA].some((year) => yearsB.has(year));
    if (!sharedYear) return false;
  }

  if (a.size === 0 || b.size === 0) return false;
  let intersection = 0;
  let namesShared = false;
  for (const token of a) {
    if (!b.has(token)) continue;
    intersection += 1;
    if (!/^\d+$/.test(token)) namesShared = true;
  }
  // A shared year or number alone says nothing.
  if (!namesShared) return false;
  const same = () => [...a].join(' ') === [...b].join(' ');
  if (a.size < 3 || b.size < 3 || !ownA.size || !ownB.size) return same();
  if (intersection < 3) return false;
  // "Bocconi summer school" is not "Warsaw summer school": they must share a name,
  // and only one of the two may add words of its own.
  const extra = (mine, theirs) => [...mine].some((token) => !theirs.has(token));
  const extraA = extra(ownA, ownB);
  if (extraA && extra(ownB, ownA)) return false;
  // The shared word must be a name: "8 competitions" is not "8 conferences".
  if (![...ownA].some((token) => ownB.has(token) && !/^\d+$/.test(token))) return false;
  const union = a.size + b.size - intersection;
  return intersection / union >= 0.5;
}

/** False for what a site shows instead of the page: a sign-in form, a cookie wall or a bot check. */
export function isRealPage(text) {
  // A long page may mention cookies and still be the real thing.
  return text.length >= 1500 || !/sign in to continue|must be signed in|log ?in to (?:continue|facebook|instagram)|enable javascript|checking your browser|just a moment|verify (?:that )?you(?: are|'re) (?:a )?human|access denied|(?:accept|we use) (?:all )?cookies/i.test(text);
}

export function isHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}
