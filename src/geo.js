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
  // The rest of the world: a country missing here used to read as "open to everyone".
  ['kyrgyzstan', ['kyrgyz', 'kyrgyzstani'], 'KG'], ['tajikistan', ['tajik', 'tajiks'], 'TJ'], ['turkmenistan', ['turkmen'], 'TM'], ['mongolia', ['mongolian', 'mongolians'], 'MN'],
  ['russia', ['russian', 'russians'], 'RU'], ['russian federation', [], 'RU'], ['cyprus', ['cypriot', 'cypriots'], 'CY'], ['malta', ['maltese'], 'MT'], ['luxembourg', ['luxembourgish'], 'LU'],
  ['iceland', ['icelandic'], 'IS'], ['liechtenstein', [], 'LI'], ['monaco', [], 'MC'], ['andorra', ['andorran'], 'AD'], ['san marino', [], 'SM'],
  ['bosnia and herzegovina', ['bosnian', 'bosnians'], 'BA'], ['bosnia', [], 'BA'], ['montenegro', ['montenegrin', 'montenegrins'], 'ME'], ['north macedonia', ['macedonian', 'macedonians'], 'MK'], ['albania', ['albanian', 'albanians'], 'AL'], ['kosovo', ['kosovar', 'kosovars', 'kosovan', 'kosovans'], 'XK'],
  ['england', ['english residents'], 'GB'], ['scotland', ['scottish'], 'GB'], ['wales', ['welsh'], 'GB'], ['northern ireland', ['northern irish'], 'GB'], ['great britain', [], 'GB'],
  ['united states of america', [], 'US'], ['puerto rico', ['puerto rican', 'puerto ricans'], 'PR'], ['hong kong', ['hongkonger', 'hongkongers'], 'HK'], ['macau', [], 'MO'], ['north korea', [], 'KP'], ['korea', [], 'KR'],
  ['jamaica', ['jamaican', 'jamaicans'], 'JM'], ['trinidad and tobago', ['trinidadian', 'trinidadians'], 'TT'], ['barbados', ['barbadian', 'barbadians'], 'BB'], ['bahamas', ['bahamian', 'bahamians'], 'BS'], ['haiti', ['haitian', 'haitians'], 'HT'], ['dominican republic', [], 'DO'], ['cuba', ['cuban', 'cubans'], 'CU'], ['belize', ['belizean', 'belizeans'], 'BZ'], ['guyana', ['guyanese'], 'GY'], ['suriname', ['surinamese'], 'SR'],
  ['guatemala', ['guatemalan', 'guatemalans'], 'GT'], ['honduras', ['honduran', 'hondurans'], 'HN'], ['el salvador', ['salvadoran', 'salvadorans'], 'SV'], ['nicaragua', ['nicaraguan', 'nicaraguans'], 'NI'], ['costa rica', ['costa rican', 'costa ricans'], 'CR'], ['panama', ['panamanian', 'panamanians'], 'PA'],
  ['ecuador', ['ecuadorian', 'ecuadorians'], 'EC'], ['bolivia', ['bolivian', 'bolivians'], 'BO'], ['paraguay', ['paraguayan', 'paraguayans'], 'PY'], ['uruguay', ['uruguayan', 'uruguayans'], 'UY'], ['venezuela', ['venezuelan', 'venezuelans'], 'VE'],
  ['syria', ['syrian', 'syrians'], 'SY'], ['yemen', ['yemeni', 'yemenis'], 'YE'], ['oman', ['omani', 'omanis'], 'OM'], ['kuwait', ['kuwaiti', 'kuwaitis'], 'KW'], ['bahrain', ['bahraini', 'bahrainis'], 'BH'], ['libya', ['libyan', 'libyans'], 'LY'], ['uae', [], 'AE'],
  ['myanmar', ['burmese'], 'MM'], ['cambodia', ['cambodian', 'cambodians'], 'KH'], ['laos', ['laotian', 'laotians'], 'LA'], ['brunei', ['bruneian', 'bruneians'], 'BN'], ['timor-leste', ['timorese'], 'TL'], ['maldives', ['maldivian', 'maldivians'], 'MV'], ['bhutan', ['bhutanese'], 'BT'], ['fiji', ['fijian', 'fijians'], 'FJ'], ['papua new guinea', [], 'PG'],
  ['niger', ['nigerien', 'nigeriens'], 'NE'], ['guinea', ['guinean', 'guineans'], 'GN'], ['ivory coast', ['ivorian', 'ivorians'], 'CI'], ["cote d'ivoire", [], 'CI'], ['mali', ['malian', 'malians'], 'ML'], ['burkina faso', ['burkinabe'], 'BF'], ['benin', ['beninese'], 'BJ'], ['togo', ['togolese'], 'TG'], ['liberia', ['liberian', 'liberians'], 'LR'], ['sierra leone', ['sierra leonean', 'sierra leoneans'], 'SL'], ['gambia', ['gambian', 'gambians'], 'GM'], ['mauritania', ['mauritanian', 'mauritanians'], 'MR'], ['cape verde', ['cape verdean', 'cape verdeans'], 'CV'],
  ['angola', ['angolan', 'angolans'], 'AO'], ['mozambique', ['mozambican', 'mozambicans'], 'MZ'], ['namibia', ['namibian', 'namibians'], 'NA'], ['lesotho', ['basotho'], 'LS'], ['eswatini', ['swazi', 'swazis'], 'SZ'], ['madagascar', ['malagasy'], 'MG'], ['mauritius', ['mauritian', 'mauritians'], 'MU'], ['seychelles', ['seychellois'], 'SC'],
  ['burundi', ['burundian', 'burundians'], 'BI'], ['congo', ['congolese'], 'CD'], ['gabon', ['gabonese'], 'GA'], ['chad', ['chadian', 'chadians'], 'TD'], ['south sudan', ['south sudanese'], 'SS'], ['eritrea', ['eritrean', 'eritreans'], 'ER'], ['djibouti', ['djiboutian', 'djiboutians'], 'DJ'],
];

const EU = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'];
const EUROPE_EXTRA = ['GB', 'NO', 'CH', 'IS', 'LI', 'UA', 'MD', 'RS', 'BA', 'ME', 'MK', 'AL', 'BY', 'XK'];
const CEE = ['PL', 'CZ', 'SK', 'HU', 'RO', 'BG', 'HR', 'SI', 'LT', 'LV', 'EE', 'UA', 'MD', 'RS', 'BA', 'ME', 'MK', 'AL', 'BY', 'XK'];
const AFRICA = ['NG', 'GH', 'KE', 'ZA', 'UG', 'TZ', 'RW', 'ET', 'EG', 'MA', 'TN', 'DZ', 'CM', 'SN', 'ZW', 'ZM', 'MW', 'BW', 'SD', 'SO', 'NE', 'GN', 'CI', 'ML', 'BF', 'BJ', 'TG', 'LR', 'SL', 'GM', 'MR', 'CV', 'AO', 'MZ', 'NA', 'LS', 'SZ', 'MG', 'MU', 'SC', 'BI', 'CD', 'GA', 'TD', 'SS', 'ER', 'DJ', 'LY'];
const ASIA = ['PK', 'IN', 'BD', 'LK', 'NP', 'AF', 'ID', 'PH', 'VN', 'MY', 'TH', 'CN', 'JP', 'KR', 'TW', 'SG', 'KZ', 'UZ', 'KG', 'TJ', 'TM', 'MN', 'HK', 'MO', 'KP', 'MM', 'KH', 'LA', 'BN', 'TL', 'MV', 'BT'];
const LATAM = ['MX', 'BR', 'AR', 'CO', 'CL', 'PE', 'GT', 'HN', 'SV', 'NI', 'CR', 'PA', 'EC', 'BO', 'PY', 'UY', 'VE', 'DO', 'CU', 'HT'];
const MENA = ['EG', 'MA', 'TN', 'DZ', 'JO', 'LB', 'SA', 'AE', 'QA', 'IQ', 'IR', 'PS', 'IL', 'TR', 'SY', 'YE', 'OM', 'KW', 'BH', 'LY'];
const ASEAN = ['ID', 'PH', 'VN', 'MY', 'TH', 'SG', 'MM', 'KH', 'LA', 'BN'];
const EASTERN_PARTNERSHIP = ['AM', 'AZ', 'BY', 'GE', 'MD', 'UA'];
const COMMONWEALTH = ['GB', 'CA', 'AU', 'NZ', 'IN', 'PK', 'BD', 'LK', 'NG', 'GH', 'KE', 'ZA', 'UG', 'TZ', 'RW', 'CM', 'ZM', 'MW', 'BW', 'MY', 'SG'];
const CARIBBEAN = ['JM', 'TT', 'BB', 'BS', 'HT', 'DO', 'CU', 'BZ', 'GY', 'SR', 'AG', 'DM', 'GD', 'KN', 'LC', 'VC', 'BM', 'PR'];
const NORTH_AMERICA = ['US', 'CA', 'MX'];
const NORDIC = ['DK', 'FI', 'IS', 'NO', 'SE'];
const BALKANS = ['AL', 'BA', 'BG', 'HR', 'GR', 'XK', 'ME', 'MK', 'RO', 'RS', 'SI'];
const CIS = ['AM', 'AZ', 'BY', 'KZ', 'KG', 'MD', 'RU', 'TJ', 'TM', 'UZ'];
const BALTIC = ['EE', 'LV', 'LT'];
/** European Space Agency: member and associate states, and Canada, which takes part. */
const ESA = ['AT', 'BE', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LU', 'NL', 'NO', 'PL', 'PT', 'RO', 'SI', 'ES', 'SE', 'CH', 'GB', 'LV', 'LT', 'SK', 'CA'];
const GULF = ['SA', 'AE', 'QA', 'KW', 'BH', 'OM'];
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
  CARIBBEAN,
  NORTH_AMERICA,
  NORDIC,
  BALKANS,
  CIS,
  GULF,
  BALTIC,
  ESA,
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
  CARIBBEAN: 'the Caribbean',
  NORTH_AMERICA: 'North America',
  NORDIC: 'the Nordic countries',
  BALKANS: 'the Balkans',
  CIS: 'CIS countries',
  GULF: 'the Gulf states',
  BALTIC: 'the Baltic states',
  ESA: 'ESA member states',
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
  [/\bcaribbean\b/i, 'CARIBBEAN'],
  [/\bnorth\s+america(?:n|ns)?\b/i, 'NORTH_AMERICA'],
  [/\b(?:nordics?|scandinavian?)\b/i, 'NORDIC'],
  [/\bbalkans?\b/i, 'BALKANS'],
  [/\bbaltic\s+(?:states|countries)\b/i, 'BALTIC'],
  [/\b(?:esa|european\s+space\s+agency)\b/i, 'ESA'],
  [/\b(?:cis\s+(?:countries|states|region)|cis$|commonwealth\s+of\s+independent\s+states)/i, 'CIS'],
  [/\b(?:gcc|gulf\s+(?:states|countries|cooperation\s+council))\b/i, 'GULF'],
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

/**
 * "U.S. citizens or permanent residents", "UK residents" - unless others are named in the same breath.
 * Only where it says who may apply: "US citizens must also send form W-9" limits nobody.
 */
const US_UK = '(u\\.\\s?s\\.(?:a\\.)?|usa?|american|u\\.k\\.|uk|british)\\s+(?:citizens?|nationals?|permanent\\s+residents?|residents?)\\b';
const OTHERS_NAMED = '(?![^.;]{0,90}\\b(?:international|non-?\\s?u\\.?s|foreign|other\\s+countries|all\\s+(?:countries|nationalities)|worldwide|poland|polish|eu|european)\\b)';
const US_UK_PEOPLE = new RegExp(
  `(?:\\b(?:(?:who\\s+can\\s+apply|who|eligibility|eligible|requirements?)\\s*:|must\\s+be|open\\s+(?:only\\s+)?to|only|for|(?:restricted|limited)\\s+to)\\s+(?:all\\s+|young\\s+)?${US_UK}`
    + `|(?<!non[\\s-])\\b${US_UK}(?=\\s*(?:only\\b|aged?\\b|in\\s+grades?\\b|(?:or|and)\\s+(?:lawful\\s+)?permanent\\s+residents?|are\\s+eligible|(?:can|may)\\s+apply|between\\b|under\\b|over\\b|who\\s+are)))${OTHERS_NAMED}`,
  'gi',
);
/** "Who can apply: Jamaican nationals", "Kenyan nationals aged 15 to 29", "Peruvian students living in Lima". */
const DEMONYM_WHO = new RegExp(
  `(?:\\b(?:who\\s+can\\s+apply|who|eligibility|eligible)\\s*:\\s*(?:young\\s+)?(${DEMONYM_ALT})\\s+${PEOPLE}|\\b(${DEMONYM_ALT})\\s+(?:citizens?|nationals?|residents?)\\s+(?:aged?|between|living|residing|under|over)\\b)`,
  'gi',
);

/** "open to Nigerians" */
const OPEN_TO_PEOPLE = new RegExp(`\\bopen\\s+(?:only\\s+)?to\\s+(${DEMONYM_ALT})\\b(?!\\s+(?:universit|school|compan|institution|organi))`, 'gi');

const REGION_AUDIENCE =
  /\b(?:for|to|open\s+to|from|calling(?:\s+all)?)\s+(?:all\s+)?(?:(?:young|talented|outstanding|aspiring|emerging)\s+){0,2}((?:sub[\s-]saharan\s+)?africa(?:n|ns)?|asia(?:n|ns)?|latin\s+america(?:n|ns)?|arab|european|eu|commonwealth|asean|mena|eastern\s+partnership|central\s+(?:and|&)\s+eastern\s+europe(?:an)?|developing\s+(?:countries|nations|economies)|low[\s-]+(?:and|&)[\s-]+middle[\s-]+income\s+countries|lmics?|the\s+global\s+south|global\s+south)(?:\s+(?:countries|nations|region|citizens?|nationals?|students?|youths?|young\s+people|women|entrepreneurs?|leaders?|researchers?|scholars?|applicants?|innovators?|changemakers?))?\b/gi;

/** "citizens of EU member states", "residents of the European Union", "students from developing countries". */
const REGION_WORDS =
  '(?:the\\s+)?(?:european\\s+union|european\\s+economic\\s+area|eu(?:\\s*\\/\\s*eea)?|eea|europe|european\\s+countries|(?:sub[\\s-]saharan\\s+)?africa|african\\s+countries|asia|asian\\s+countries|latin\\s+america|(?:english[\\s-]speaking\\s+)?caribbean|middle\\s+east|mena|asean|commonwealth|developing\\s+countries|low[\\s-]+(?:and|&)[\\s-]+middle[\\s-]+income\\s+countries|lmics?|global\\s+south)';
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
  for (const match of clean.matchAll(US_UK_PEOPLE)) add([/^(?:u\.?k|british)/i.test(match[1] ?? match[2]) ? 'GB' : 'US'], match[0]);
  for (const match of clean.matchAll(DEMONYM_WHO)) {
    const code = DEMONYM_TO_CODE.get((match[1] ?? match[2]).toLowerCase());
    if (code) add([code], match[0]);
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

/**
 * Who a one-line summary says it is for: "for US 11th and 12th graders", "for Caribbean high school students".
 * Only for the AI's own sentence: on a page of prose this would read far too much into "for".
 */
const SUMMARY_PLACES = `(?:${DEMONYM_ALT}|${COUNTRY_ALT}|african|asian|european|caribbean|latin\\s+american|north\\s+american|nordic|scandinavian|balkan|arab|commonwealth|eu)`;
const SUMMARY_AUDIENCE = new RegExp(
  `\\b(?:for|open\\s+to)\\s+(?:(?:all|young|talented|female|secondary|high[\\s-]school|school)\\s+){0,2}((?:US|UK|U\\.S\\.|U\\.K\\.|${SUMMARY_PLACES})(?:(?!\\b(?:at|in|with|by|on|from|who|of|for|to|schools|colleges|universit\\w+|exchange|parliament)\\b)[^,.;:()]){0,45}?\\b(?:students?|pupils?|graders?|teens?|teenagers?|youths?|young\\s+people|citizens?|residents?|nationals?|high[\\s-]schoolers?|schoolchildren|girls|boys|women|under-\\d+s?))\\b`,
  'i',
);

export function geoFromSummary(summary) {
  const phrase = SUMMARY_AUDIENCE.exec(String(summary ?? ''))?.[1];
  if (!phrase || /\b(?:international|worldwide|foreign|global|other|abroad)\b/i.test(phrase)) return null;
  const places = new Set(codesIn(phrase));
  if (/\bU\.?S\b/.test(phrase)) places.add('US');
  if (/\bU\.?K\b/.test(phrase)) places.add('GB');
  const region = regionIn(phrase);
  if (region) places.add(region);
  if (!places.size) return null;
  return { restricted: true, allowed: [...places], except: [], evidence: phrase.slice(0, 100) };
}

const US_STATES =
  /^(?:alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new\s+hampshire|new\s+jersey|new\s+york(?:\s+(?:city|state))?|north\s+carolina|north\s+dakota|ohio|oklahoma|oregon|pennsylvania|rhode\s+island|south\s+carolina|south\s+dakota|tennessee|texas|utah|vermont|virginia|washington(?:\s+(?:dc|state))?|west\s+virginia|wisconsin|wyoming)$/i;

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
    // "United Kingdom, 20+ countries via international rounds": the list goes on, so it rules nobody out.
    if (/\b(?:\d+\+?\s+(?:other\s+)?countries|(?:other|many|most)\s+countries|international\s+(?:rounds?|entries|teams|students|schools|applicants))\b/i.test(value) && !/^(?:no|not)\b/i.test(value)) return null;
    if (REGIONS[value.toUpperCase()] || value.toUpperCase() === 'DEVELOPING') {
      out.add(value.toUpperCase());
      continue;
    }
    if (US_STATES.test(value)) {
      out.add('US');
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
