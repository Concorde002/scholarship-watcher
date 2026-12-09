/**
 * Nationality / residence restrictions.
 *
 * Aggregator posts bury the single most important eligibility rule in a
 * headline ("... for young Nigerian students") or a sentence ("you must live
 * in Canada"). This module turns that into data:
 *
 *   { restricted: true,  allowed: ['NG'], except: [], evidence: 'Nigerian students' }
 *   { restricted: false, allowed: ['any'], except: ['US'], evidence: 'all countries except the US' }
 *   { restricted: null,  allowed: [], except: [], evidence: null }   // nothing stated
 *
 * Codes are ISO-3166 alpha-2. Regions are upper-case names (EU, EUROPE, AFRICA,
 * DEVELOPING, ...) and are expanded by `inRegion`.
 */

/** name, demonym(s), ISO code. Only countries that actually show up in feeds. */
const COUNTRIES = [
  ['nigeria', ['nigerian', 'nigerians'], 'NG'],
  ['ghana', ['ghanaian', 'ghanaians'], 'GH'],
  ['kenya', ['kenyan', 'kenyans'], 'KE'],
  ['south africa', ['south african', 'south africans'], 'ZA'],
  ['uganda', ['ugandan', 'ugandans'], 'UG'],
  ['tanzania', ['tanzanian', 'tanzanians'], 'TZ'],
  ['rwanda', ['rwandan', 'rwandans'], 'RW'],
  ['ethiopia', ['ethiopian', 'ethiopians'], 'ET'],
  ['egypt', ['egyptian', 'egyptians'], 'EG'],
  ['morocco', ['moroccan', 'moroccans'], 'MA'],
  ['tunisia', ['tunisian', 'tunisians'], 'TN'],
  ['algeria', ['algerian', 'algerians'], 'DZ'],
  ['cameroon', ['cameroonian', 'cameroonians'], 'CM'],
  ['senegal', ['senegalese'], 'SN'],
  ['zimbabwe', ['zimbabwean', 'zimbabweans'], 'ZW'],
  ['zambia', ['zambian', 'zambians'], 'ZM'],
  ['malawi', ['malawian', 'malawians'], 'MW'],
  ['botswana', ['motswana', 'batswana'], 'BW'],
  ['sudan', ['sudanese'], 'SD'],
  ['somalia', ['somali', 'somalis'], 'SO'],
  ['pakistan', ['pakistani', 'pakistanis'], 'PK'],
  ['india', ['indian', 'indians'], 'IN'],
  ['bangladesh', ['bangladeshi', 'bangladeshis'], 'BD'],
  ['sri lanka', ['sri lankan', 'sri lankans'], 'LK'],
  ['nepal', ['nepali', 'nepalese'], 'NP'],
  ['afghanistan', ['afghan', 'afghans'], 'AF'],
  ['indonesia', ['indonesian', 'indonesians'], 'ID'],
  ['philippines', ['filipino', 'filipinos', 'filipina'], 'PH'],
  ['vietnam', ['vietnamese'], 'VN'],
  ['malaysia', ['malaysian', 'malaysians'], 'MY'],
  ['thailand', ['thai'], 'TH'],
  ['china', ['chinese'], 'CN'],
  ['japan', ['japanese'], 'JP'],
  ['south korea', ['korean', 'koreans'], 'KR'],
  ['taiwan', ['taiwanese'], 'TW'],
  ['singapore', ['singaporean', 'singaporeans'], 'SG'],
  ['united states', ['american', 'americans', 'u.s.', 'us'], 'US'],
  ['usa', [], 'US'],
  ['u.s.', [], 'US'],
  ['canada', ['canadian', 'canadians'], 'CA'],
  ['mexico', ['mexican', 'mexicans'], 'MX'],
  ['brazil', ['brazilian', 'brazilians'], 'BR'],
  ['argentina', ['argentine', 'argentinian', 'argentinians'], 'AR'],
  ['colombia', ['colombian', 'colombians'], 'CO'],
  ['chile', ['chilean', 'chileans'], 'CL'],
  ['peru', ['peruvian', 'peruvians'], 'PE'],
  ['united kingdom', ['british', 'uk'], 'GB'],
  ['uk', [], 'GB'],
  ['ireland', ['irish'], 'IE'],
  ['australia', ['australian', 'australians'], 'AU'],
  ['new zealand', ['new zealander', 'new zealanders'], 'NZ'],
  ['germany', ['german', 'germans'], 'DE'],
  ['france', ['french'], 'FR'],
  ['italy', ['italian', 'italians'], 'IT'],
  ['spain', ['spanish'], 'ES'],
  ['portugal', ['portuguese'], 'PT'],
  ['netherlands', ['dutch'], 'NL'],
  ['belgium', ['belgian', 'belgians'], 'BE'],
  ['switzerland', ['swiss'], 'CH'],
  ['austria', ['austrian', 'austrians'], 'AT'],
  ['sweden', ['swedish'], 'SE'],
  ['norway', ['norwegian', 'norwegians'], 'NO'],
  ['denmark', ['danish'], 'DK'],
  ['finland', ['finnish'], 'FI'],
  ['poland', ['polish', 'poles'], 'PL'],
  ['czech republic', ['czech'], 'CZ'],
  ['czechia', [], 'CZ'],
  ['slovakia', ['slovak'], 'SK'],
  ['hungary', ['hungarian', 'hungarians'], 'HU'],
  ['romania', ['romanian', 'romanians'], 'RO'],
  ['bulgaria', ['bulgarian', 'bulgarians'], 'BG'],
  ['greece', ['greek', 'greeks'], 'GR'],
  ['croatia', ['croatian', 'croatians'], 'HR'],
  ['slovenia', ['slovenian', 'slovenians'], 'SI'],
  ['serbia', ['serbian', 'serbians'], 'RS'],
  ['lithuania', ['lithuanian', 'lithuanians'], 'LT'],
  ['latvia', ['latvian', 'latvians'], 'LV'],
  ['estonia', ['estonian', 'estonians'], 'EE'],
  ['ukraine', ['ukrainian', 'ukrainians'], 'UA'],
  ['moldova', ['moldovan', 'moldovans'], 'MD'],
  ['belarus', ['belarusian', 'belarusians'], 'BY'],
  ['georgia', ['georgian', 'georgians'], 'GE'],
  ['armenia', ['armenian', 'armenians'], 'AM'],
  ['azerbaijan', ['azerbaijani', 'azerbaijanis'], 'AZ'],
  ['turkey', ['turkish', 'türkiye'], 'TR'],
  ['israel', ['israeli', 'israelis'], 'IL'],
  ['palestine', ['palestinian', 'palestinians'], 'PS'],
  ['jordan', ['jordanian', 'jordanians'], 'JO'],
  ['lebanon', ['lebanese'], 'LB'],
  ['saudi arabia', ['saudi', 'saudis'], 'SA'],
  ['united arab emirates', ['emirati', 'emiratis', 'uae'], 'AE'],
  ['qatar', ['qatari', 'qataris'], 'QA'],
  ['iraq', ['iraqi', 'iraqis'], 'IQ'],
  ['iran', ['iranian', 'iranians'], 'IR'],
  ['kazakhstan', ['kazakh', 'kazakhstani'], 'KZ'],
  ['uzbekistan', ['uzbek', 'uzbeks'], 'UZ'],
];

const EU = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'];
const EUROPE_EXTRA = ['GB', 'NO', 'CH', 'IS', 'LI', 'UA', 'MD', 'RS', 'BA', 'ME', 'MK', 'AL', 'BY', 'XK'];
const CEE = ['PL', 'CZ', 'SK', 'HU', 'RO', 'BG', 'HR', 'SI', 'LT', 'LV', 'EE', 'UA', 'MD', 'RS', 'BA', 'ME', 'MK', 'AL', 'BY', 'XK'];
const AFRICA = ['NG', 'GH', 'KE', 'ZA', 'UG', 'TZ', 'RW', 'ET', 'EG', 'MA', 'TN', 'DZ', 'CM', 'SN', 'ZW', 'ZM', 'MW', 'BW', 'SD', 'SO'];
const ASIA = ['PK', 'IN', 'BD', 'LK', 'NP', 'AF', 'ID', 'PH', 'VN', 'MY', 'TH', 'CN', 'JP', 'KR', 'TW', 'SG', 'KZ', 'UZ'];
const LATAM = ['MX', 'BR', 'AR', 'CO', 'CL', 'PE'];
const MENA = ['EG', 'MA', 'TN', 'DZ', 'JO', 'LB', 'SA', 'AE', 'QA', 'IQ', 'IR', 'PS', 'IL', 'TR'];
const ASEAN = ['ID', 'PH', 'VN', 'MY', 'TH', 'SG'];
const EASTERN_PARTNERSHIP = ['AM', 'AZ', 'BY', 'GE', 'MD', 'UA'];
const COMMONWEALTH = ['GB', 'CA', 'AU', 'NZ', 'IN', 'PK', 'BD', 'LK', 'NG', 'GH', 'KE', 'ZA', 'UG', 'TZ', 'RW', 'CM', 'ZM', 'MW', 'BW', 'MY', 'SG'];
/**
 * High-income economies (World Bank). "Developing countries", "LMICs" and
 * "Global South" exclude these. Kept short: only the ones whose residents use
 * this tool and that an aggregator would plausibly exclude.
 */
const HIGH_INCOME = [...EU, 'GB', 'NO', 'CH', 'IS', 'US', 'CA', 'AU', 'NZ', 'JP', 'KR', 'TW', 'SG', 'IL', 'SA', 'AE', 'QA'];

const EEA = [...EU, 'NO', 'IS', 'LI'];

const REGIONS = {
  EU,
  EEA,
  EUROPE: [...EU, ...EUROPE_EXTRA],
  CEE,
  AFRICA,
  ASIA,
  LATAM,
  MENA,
  ASEAN,
  EASTERN_PARTNERSHIP,
  COMMONWEALTH,
};

/** True when ISO code `code` belongs to `region` (a code or region name). */
export function inRegion(code, region) {
  const c = String(code ?? '').toUpperCase();
  const r = String(region ?? '').toUpperCase();
  if (!c || !r) return false;
  if (r === 'ANY') return true;
  if (r === c) return true;
  if (r === 'DEVELOPING') return !HIGH_INCOME.includes(c);
  return Boolean(REGIONS[r]?.includes(c));
}

const REGION_NAMES = {
  EU: 'EU',
  EEA: 'EU/EEA',
  EUROPE: 'Europe',
  CEE: 'Central & Eastern Europe',
  AFRICA: 'Africa',
  ASIA: 'Asia',
  LATAM: 'Latin America',
  MENA: 'Middle East & North Africa',
  ASEAN: 'ASEAN',
  EASTERN_PARTNERSHIP: 'Eastern Partnership',
  COMMONWEALTH: 'Commonwealth',
  DEVELOPING: 'developing countries',
  ANY: 'all countries',
};

const CODE_NAMES = Object.fromEntries(
  COUNTRIES.filter(([name]) => name.length > 3).map(([name, , code]) => [
    code,
    name.replace(/\b\w/g, (letter) => letter.toUpperCase()),
  ]),
);

export function placeName(code) {
  const c = String(code ?? '').toUpperCase();
  return REGION_NAMES[c] ?? CODE_NAMES[c] ?? c;
}

function escapeRe(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const NAME_TO_CODE = new Map();
const DEMONYM_TO_CODE = new Map();
for (const [name, demonyms, code] of COUNTRIES) {
  NAME_TO_CODE.set(name, code);
  for (const demonym of demonyms) DEMONYM_TO_CODE.set(demonym, code);
}

const REGION_ALIASES = [
  [/\b(?:eea|european\s+economic\s+area)\b/i, 'EEA'],
  [/\b(?:european\s+union|eu)\b/i, 'EU'],
  [/\beurope(?:an)?\b/i, 'EUROPE'],
  [/\b(?:central\s+(?:and|&)\s+eastern\s+europe(?:an)?|cee|visegr[aá]d|v4)\b/i, 'CEE'],
  [/\b(?:sub[\s-]saharan\s+)?africa(?:n|ns)?\b/i, 'AFRICA'],
  [/\basia(?:n|ns)?\b/i, 'ASIA'],
  [/\blatin\s+america(?:n|ns)?\b/i, 'LATAM'],
  [/\b(?:mena|middle\s+east(?:ern)?|arab)\b/i, 'MENA'],
  [/\basean\b/i, 'ASEAN'],
  [/\beastern\s+partnership\b/i, 'EASTERN_PARTNERSHIP'],
  [/\bcommonwealth\b/i, 'COMMONWEALTH'],
  [
    /\b(?:developing\s+(?:countries|nations|economies)|low[\s-]+(?:and|&)[\s-]+middle[\s-]+income|lmics?|global\s+south|low[\s-]income\s+countries|dac[\s-]list|oda[\s-]eligible)\b/i,
    'DEVELOPING',
  ],
];

const COUNTRY_ALT = [...NAME_TO_CODE.keys()].sort((a, b) => b.length - a.length).map(escapeRe).join('|');
const DEMONYM_ALT = [...DEMONYM_TO_CODE.keys()]
  .filter((demonym) => demonym !== 'us' && demonym !== 'uk' && demonym !== 'u.s.')
  .sort((a, b) => b.length - a.length)
  .map(escapeRe)
  .join('|');

const PEOPLE =
  '(?:students?|youths?|young\\s+people|citizens?|nationals?|women|girls|graduates?|undergraduates?|entrepreneurs?|leaders?|researchers?|scholars?|applicants?|teachers?|journalists?|creatives?|innovators?|professionals?|changemakers?|artists?|writers?|pupils?|teens?|teenagers?|delegates?|candidates?)';

/** "for (young) Nigerian students", "to Ghanaian youth". */
const DEMONYM_AUDIENCE = new RegExp(
  `\\b(?:for|to|open\\s+to|calling(?:\\s+all)?|among)\\s+(?:all\\s+)?(?:(?:young|talented|outstanding|brilliant|aspiring|exceptional|undergraduate|postgraduate|female|male|emerging|early[\\s-]career|indigenous|rural)\\s+){0,3}(${DEMONYM_ALT})\\s+${PEOPLE}\\b`,
  'gi',
);

/** "Nigerian citizens only", "Kenyan nationals are eligible". */
const DEMONYM_ONLY = new RegExp(
  `\\b(${DEMONYM_ALT})\\s+(?:citizens?|nationals?|residents?|students?)\\s+(?:only|are\\s+eligible|can\\s+apply|may\\s+apply|who\\s+are)\\b`,
  'gi',
);

/** "citizens of Nigeria, Ghana or Kenya", "residents of Canada". */
const COUNTRY_LIST = `(?:the\\s+)?(?:${COUNTRY_ALT})(?:\\s*(?:,|\\bor\\b|\\band\\b|\\/)\\s*(?:the\\s+)?(?:${COUNTRY_ALT}))*`;
const CITIZENS_OF = new RegExp(
  `\\b(?:citizens?|nationals?|residents?|passport\\s+holders?|people|students?|youths?|applicants?|candidates?)\\s+(?:of|from)\\s+(${COUNTRY_LIST})\\b`,
  'gi',
);

/** "must be a citizen of / resident in Canada", "you must live in Canada". */
const MUST_LIVE = new RegExp(
  `\\b(?:must|should|need\\s+to|have\\s+to|required\\s+to)\\s+(?:be\\s+)?(?:a\\s+)?(?:citizens?|nationals?|residents?|living|based|residing|live|reside)\\s+(?:of|in)\\s+(${COUNTRY_LIST})\\b`,
  'gi',
);
const LIVE_IN = new RegExp(
  `(?:\\bif\\s+you|,|\\band|\\bwho|\\byou)\\s+(?:currently\\s+)?(?:live|reside|are\\s+based|are\\s+living|are\\s+residing)\\s+in\\s+(${COUNTRY_LIST})\\b`,
  'gi',
);

/** "open to Nigerians" */
const OPEN_TO_PEOPLE = new RegExp(`\\bopen\\s+(?:only\\s+)?to\\s+(${DEMONYM_ALT})\\b(?!\\s+(?:universit|school|compan|institution|organi))`, 'gi');

const REGION_AUDIENCE =
  /\b(?:for|to|open\s+to|from|calling(?:\s+all)?)\s+(?:all\s+)?(?:(?:young|talented|outstanding|aspiring|emerging)\s+){0,2}((?:sub[\s-]saharan\s+)?africa(?:n|ns)?|asia(?:n|ns)?|latin\s+america(?:n|ns)?|arab|european|eu|commonwealth|asean|mena|eastern\s+partnership|central\s+(?:and|&)\s+eastern\s+europe(?:an)?|developing\s+(?:countries|nations|economies)|low[\s-]+(?:and|&)[\s-]+middle[\s-]+income\s+countries|lmics?|the\s+global\s+south|global\s+south)(?:\s+(?:countries|nations|region|citizens?|nationals?|students?|youths?|young\s+people|women|entrepreneurs?|leaders?|researchers?|scholars?|applicants?|innovators?|changemakers?))?\b/gi;

/** "citizens of EU member states", "residents of the European Union", "students from developing countries". */
const REGION_WORDS =
  '(?:the\\s+)?(?:european\\s+union|european\\s+economic\\s+area|eu(?:\\s*\\/\\s*eea)?|eea|europe|european\\s+countries|(?:sub[\\s-]saharan\\s+)?africa|african\\s+countries|asia|asian\\s+countries|latin\\s+america|middle\\s+east|mena|asean|commonwealth|developing\\s+countries|low[\\s-]+(?:and|&)[\\s-]+middle[\\s-]+income\\s+countries|lmics?|global\\s+south)';
const REGION_OF = new RegExp(
  `\\b(?:citizens?|nationals?|residents?|passport\\s+holders?|students?|youths?|young\\s+people|applicants?|candidates?)\\s+(?:of|from)\\s+(?:an?\\s+)?(${REGION_WORDS})(?:\\s+(?:member\\s+states?|countries|nations))?\\b`,
  'gi',
);
/** "EU citizens", "EU/EEA nationals", "African passport holders". */
const REGION_PREFIX = /\b(eu(?:\s*\/\s*eea)?|eea|european|african|asian|commonwealth)\s+(?:citizens?|nationals?|passport\s+holders?|residents?)\b/gi;

/** Open eligibility. Only used when no restriction is found. */
const OPEN_TO_ALL =
  /\b(?:open\s+to\s+(?:applicants\s+from\s+)?(?:all|any)\s+(?:nationalit(?:y|ies)|countries|citizens)|(?:all|any)\s+nationalit(?:y|ies)|all\s+countries\s+(?:are\s+)?eligible|(?:students?|applicants?|young\s+people|youths?|participants?|candidates?|teens?|teenagers?)\s+from\s+(?:all\s+over\s+the\s+world|around\s+the\s+world|across\s+the\s+(?:world|globe)|any\s+country|all\s+countries|every\s+country)|from\s+all\s+over\s+the\s+world|worldwide|international\s+(?:students|applicants)\s+(?:are\s+)?(?:eligible|welcome)|regardless\s+of\s+nationality)\b/i;

const EXCEPT =
  /\b(?:all\s+countries|all\s+nationalities|any\s+country|worldwide|everyone)\s+(?:except|excluding|other\s+than|but\s+not)\s+([^.;\n]{2,120})/i;

function codesIn(fragment) {
  const text = ` ${String(fragment ?? '').toLowerCase()} `;
  const found = new Set();
  for (const [name, code] of NAME_TO_CODE) {
    const re = new RegExp(`(?:^|[^a-z])${escapeRe(name)}(?:[^a-z]|$)`, 'i');
    if (re.test(text)) found.add(code);
  }
  for (const [demonym, code] of DEMONYM_TO_CODE) {
    if (demonym.length <= 3) continue;
    const re = new RegExp(`(?:^|[^a-z])${escapeRe(demonym)}(?:[^a-z]|$)`, 'i');
    if (re.test(text)) found.add(code);
  }
  return [...found];
}

function regionIn(fragment) {
  for (const [re, region] of REGION_ALIASES) {
    if (re.test(fragment)) return region;
  }
  return null;
}

/**
 * Detect a nationality/residence restriction in free text.
 * Title matches are trusted most; the body is used to find more.
 */
/** Feed boilerplate and source names that look like audiences ("Opportunities For Africans"). */
const BOILERPLATE = [
  /\bthe\s+post\s+.{0,400}?\s+appeared\s+first\s+on\s+[^.]{0,80}\.?/gi,
  /\bopportunities\s+for\s+(?:africans|youth|young\s+people)\b/gi,
  /\bafter\s*school\s*africa\b/gi,
  /\bscholarships?\s+for\s+africans\b(?=\s*(?:\.|$|\|))/gi,
];

export function extractGeo(text) {
  let clean = String(text ?? '').replace(/\s+/g, ' ');
  for (const re of BOILERPLATE) clean = clean.replace(re, ' ');
  if (!clean.trim()) return { restricted: null, allowed: [], except: [], evidence: null };

  const allowed = new Set();
  const evidence = [];
  const add = (codes, match) => {
    for (const code of codes) allowed.add(code);
    if (codes.length && evidence.length < 3) evidence.push(match.trim());
  };

  for (const re of [DEMONYM_AUDIENCE, DEMONYM_ONLY, OPEN_TO_PEOPLE]) {
    re.lastIndex = 0;
    for (const match of clean.matchAll(re)) {
      const code = DEMONYM_TO_CODE.get(match[1].toLowerCase());
      if (code) add([code], match[0]);
    }
  }
  for (const re of [CITIZENS_OF, MUST_LIVE, LIVE_IN]) {
    re.lastIndex = 0;
    for (const match of clean.matchAll(re)) {
      // "students from all over the world" never reaches here (needs a country name).
      add(codesIn(match[1]), match[0]);
    }
  }
  for (const re of [REGION_OF, REGION_PREFIX]) {
    re.lastIndex = 0;
    for (const match of clean.matchAll(re)) {
      const region = regionIn(match[1]);
      if (region) add([region], match[0]);
    }
  }
  REGION_AUDIENCE.lastIndex = 0;
  for (const match of clean.matchAll(REGION_AUDIENCE)) {
    const region = regionIn(match[1]);
    // "European universities" is a location, not an audience: require people or "countries" after
    // European/EU/Asian/African unless the phrase starts with "for"/"to".
    if (region) add([region], match[0]);
  }

  const exceptMatch = EXCEPT.exec(clean);
  if (exceptMatch) {
    const excluded = codesIn(exceptMatch[1]);
    if (excluded.length) {
      return { restricted: false, allowed: ['ANY'], except: excluded, evidence: exceptMatch[0].trim().slice(0, 100) };
    }
  }

  if (allowed.size) {
    return {
      restricted: true,
      allowed: [...allowed],
      except: [],
      evidence: evidence.join(' · ').slice(0, 160),
    };
  }

  const open = OPEN_TO_ALL.exec(clean);
  if (open) return { restricted: false, allowed: ['ANY'], except: [], evidence: open[0].trim() };
  return { restricted: null, allowed: [], except: [], evidence: null };
}

/** Normalise an LLM- or catalog-supplied list ("Poland", "EU", "any") to codes/regions. */
export function normalizePlaces(list) {
  if (list === null || list === undefined) return null;
  const values = Array.isArray(list) ? list : [list];
  const out = new Set();
  for (const raw of values) {
    const value = String(raw ?? '').trim();
    if (!value) continue;
    if (/^(any|all|worldwide|global|international|all\s+countries|all\s+nationalities)$/i.test(value)) {
      out.add('ANY');
      continue;
    }
    if (/^[A-Z]{2}$/.test(value)) {
      out.add(value === 'UK' ? 'GB' : value);
      continue;
    }
    if (REGIONS[value.toUpperCase()] || value.toUpperCase() === 'DEVELOPING') {
      out.add(value.toUpperCase());
      continue;
    }
    const codes = codesIn(value);
    if (codes.length) {
      for (const code of codes) out.add(code);
      continue;
    }
    const region = regionIn(value);
    if (region) out.add(region);
  }
  return [...out];
}

/**
 * Check a geo policy against a person's citizenship + residence codes.
 * @returns {{result: 'pass'|'fail'|'unknown', text: string}}
 */
export function checkGeo(geo, codes) {
  const mine = [...new Set((codes ?? []).map((code) => String(code).toUpperCase()))];
  if (!geo || geo.restricted === null || geo.restricted === undefined) {
    return { result: 'unknown', text: 'Nationality rules not stated' };
  }
  const label = mine.map(placeName).join('/');
  if (geo.except?.length && mine.some((code) => geo.except.some((ex) => inRegion(code, ex)))) {
    return { result: 'fail', text: `Excludes ${geo.except.map(placeName).join(', ')}` };
  }
  if (!geo.restricted || geo.allowed.includes('ANY')) {
    return { result: 'pass', text: geo.except?.length ? `Open to ${label}` : 'Open to all nationalities' };
  }
  const hit = geo.allowed.find((place) => mine.some((code) => inRegion(code, place)));
  if (hit) return { result: 'pass', text: `Open to ${placeName(hit)}` };
  const names = geo.allowed.map(placeName);
  return {
    result: 'fail',
    text: `Only for ${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''}`,
  };
}
