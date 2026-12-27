/**
 * Audience filtering.
 *
 * The watcher should be able to answer one narrow question: "is this
 * conference actually open to someone under 18?" Sources are inconsistent
 * about age limits, so the result is deliberately three-state:
 *
 *   yes     - explicitly open to under-18s (age range includes 17 or below,
 *             or the audience is high-school / teenage students)
 *   no      - explicitly restricted to 18+ / adults
 *   unknown - no age policy stated
 *
 * "unknown" is kept separate instead of being guessed either way. The digest
 * can either include those with an "age not stated" note or drop them.
 */

/** Bump when classify() starts storing new eligibility facts. */
export const FACTS_VERSION = 2;

const CONFERENCE_TERMS =
  /\b(conferences?|summits?|forums?|congress(?:es)?|conventions?|symposium|symposia|model\s+united\s+nations|\bmun\b|youth\s+assembly|assemblies|conclave|policy\s+dialogue|roundtables?)\b/i;

const UNDER_18_TERMS = [
  /\bunder\s+(?:the\s+age\s+of\s+)?(?:18|eighteen)\b/i,
  /\bbelow\s+(?:the\s+age\s+of\s+)?(?:18|eighteen)\b/i,
  /\byounger\s+than\s+(?:18|eighteen)\b/i,
  /\b(?:18|eighteen)\s*(?:and|or)\s*(?:under|younger)\b/i,
  /\bminors?\b/i,
  /\bteenagers?\b/i,
  /\bhigh[\s-]?schoolers?\b/i,
  /\bhigh[\s-]?school\s+(?:students?|pupils?|delegates?|participants?|applicants?)\b/i,
  /\b(?:students?|pupils?|delegates?|participants?)\s+(?:at|in|from)\s+(?:a\s+)?high[\s-]?school\b/i,
  /\bsecondary[\s-]?school\s+(?:students?|pupils?|delegates?|participants?)\b/i,
  /(?:^|\s)(?:primary|middle)\s+school\s+students?\b/i,
];

const ADULT_ONLY_TERMS = [
  /\b(?:18|eighteen)\s*\+/i,
  /\b(?:18|eighteen)\s*(?:years?|yrs?)?\s*(?:or|and)\s*(?:older|above|over|more)\b/i,
  /\b(?:at\s+least|minimum(?:\s+age)?(?:\s+of)?|must\s+be(?:\s+at\s+least)?|aged?|age\s+of|over|above)\s*(?:18|eighteen)\b/i,
  /\bnot\s+(?:be\s+)?(?:under|younger\s+than)\s*(?:18|eighteen)\b/i,
  /\bmust\s+(?:have\s+)?(?:turned|be)\s*(?:18|eighteen)\b/i,
];

const NO_AGE_LIMIT =
  /\b(?:no|without\s+(?:an?\s+)?)\s*age\s*(?:limit|restriction|requirement)\b|\b(?:all|any)\s+ages\b|\bopen\s+to\s+(?:all|any)\s+ages\b/i;

/**
 * "between 2 and 3 months" is not an age range, and neither is
 * "held between 14–20 August" (that one let a PhD camp through as "Ages 14–20").
 */
const NON_AGE_UNIT =
  /^\s*(?:days?|weeks?|months?|hours?|minutes?|%|percent|participants?|delegates?|seats?|countries|nations|(?:st|nd|rd|th)\b|(?:of\s+)?(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b)/i;

function normalizeDashes(value) {
  return String(value ?? '').replace(/[–—]/g, '-');
}

function validAgeRange(min, max) {
  return (
    Number.isInteger(min) &&
    Number.isInteger(max) &&
    min >= 10 &&
    max <= 80 &&
    min <= max
  );
}

/**
 * Pull the first credible age range out of a piece of text.
 * Returns { min, max } or null.
 */
export function extractAgeRange(text) {
  if (!text) return null;
  const clean = normalizeDashes(text);

  // "aged 15-17", "ages 14 to 18", "between 18 and 40", "age: 16 - 30".
  const contextual =
    /(?:aged?|ages?|age\s+(?:group|range|limit)|between|open\s+to)\s*:?\s*(\d{1,2})\s*(?:-|to|and)\s*(\d{1,2})\b/gi;
  let match;
  while ((match = contextual.exec(clean)) !== null) {
    const min = Number(match[1]);
    const max = Number(match[2]);
    const after = clean.slice(match.index + match[0].length);
    if (NON_AGE_UNIT.test(after)) continue;
    if (validAgeRange(min, max)) return { min, max };
  }

  // "15-17 years old", "18 to 35 years of age", "16-19 year-olds".
  const withUnit = /\b(\d{1,2})\s*(?:-|to|and)\s*(\d{1,2})\s*(?:years?|yrs?)[\s-]*(?:old|of\s+age|olds)\b/gi;
  while ((match = withUnit.exec(clean)) !== null) {
    const min = Number(match[1]);
    const max = Number(match[2]);
    if (validAgeRange(min, max)) return { min, max };
  }

  return null;
}

const plausibleAge = (value) => Number.isInteger(value) && value >= 10 && value <= 80;

/**
 * One-sided limits: "under 30", "at least 16", "16 and above", "up to 35 years".
 * Returns { min, max, evidence } with nulls for the side that is not stated.
 */
export function extractAgeBounds(text) {
  const clean = normalizeDashes(text);
  let min = null;
  let max = null;
  const evidence = [];

  const maxPatterns = [
    [/\b(?:under|below|younger\s+than)\s+(?:(?:the\s+)?age\s+(?:of\s+)?)?(\d{2})\b(?!\s*(?:%|percent|countries|participants|days|months|hours))/i, -1],
    [/\b(?:up\s+to|not\s+(?:be\s+)?(?:older|more)\s+than|no\s+older\s+than|maximum\s+age(?:\s+of)?|age\s+limit(?:\s+of)?|not\s+exceed(?:ing)?)\s*:?\s*(\d{2})\s*(?:years?)?(?:\s+old)?\b/i, 0],
    [/\b(\d{2})\s*(?:years?\s*(?:old\s*)?)?(?:or|and)\s*(?:under|younger|below)\b/i, 0],
  ];
  for (const [re, shift] of maxPatterns) {
    const match = re.exec(clean);
    if (!match) continue;
    const value = Number(match[1]) + shift;
    // "up to 35" years of experience / budget is not an age: require an age word nearby.
    const around = clean.slice(Math.max(0, match.index - 40), match.index + match[0].length + 25);
    if (shift === 0 && re === maxPatterns[1][0] && !/\b(?:age|aged|years?\s+old|years\s+of\s+age|old)\b/i.test(around)) continue;
    if (plausibleAge(value)) {
      max = value;
      evidence.push(match[0].trim());
      break;
    }
  }

  const minPatterns = [
    /\b(?:at\s+least|minimum\s+age(?:\s+of)?|must\s+be(?:\s+at\s+least)?|aged?|over|above|older\s+than)\s+(\d{2})\s*(?:years?)?(?:\s+old)?\s*(?:\+|or\s+(?:older|above|over)|and\s+(?:older|above|over))?\b/i,
    /\b(\d{2})\s*(?:years?\s*(?:old\s*)?)?(?:\+|(?:or|and)\s*(?:older|above|over|more))(?=\s|$|[.,;)])/i,
  ];
  // "under age 20", "aged 19 or younger", "age 18 or under" name the oldest age, not the youngest.
  const upperOnly = (match) =>
    /\b(?:under|below|younger\s+than|up\s+to|maximum|no\s+older\s+than)\s+(?:the\s+)?$/i.test(clean.slice(0, match.index)) ||
    /^\s*(?:years?\s*(?:old\s*)?)?(?:or|and)\s+(?:under|younger|below)\b/i.test(clean.slice(match.index + match[0].trimEnd().length));
  for (const re of minPatterns) {
    const match = [...clean.matchAll(new RegExp(re.source, 'gi'))].find((candidate) => !upperOnly(candidate));
    if (!match) continue;
    const value = Number(match[1]);
    const after = clean.slice(match.index + match[0].length, match.index + match[0].length + 20);
    if (NON_AGE_UNIT.test(after)) continue;
    // "must be 18" without older/above reads as a minimum too.
    if (plausibleAge(value)) {
      min = value;
      evidence.push(match[0].trim());
      break;
    }
  }

  if (min !== null && max !== null && min > max) return { min: null, max: null, evidence: null };
  return { min, max, evidence: evidence.length ? evidence.join(' · ') : null };
}

/**
 * Extract an age policy from free text.
 * @returns {{under18: 'yes'|'no'|'unknown', label: string|null, minAge: number|null, maxAge: number|null, evidence: string|null}}
 */
export function extractAgePolicy(text) {
  const clean = String(text ?? '');
  if (!clean) {
    return { under18: 'unknown', label: null, minAge: null, maxAge: null, evidence: null };
  }

  const range = extractAgeRange(clean);
  if (range) {
    return {
      under18: range.min <= 17 ? 'yes' : 'no',
      label: `Ages ${range.min}–${range.max}`,
      minAge: range.min,
      maxAge: range.max,
      evidence: `ages ${range.min}–${range.max}`,
    };
  }

  const bounds = extractAgeBounds(clean);
  if (bounds.min !== null || bounds.max !== null) {
    let under18 = 'unknown';
    if (bounds.min !== null) under18 = bounds.min <= 17 ? 'yes' : 'no';
    else if (bounds.max !== null && bounds.max <= 17) under18 = 'yes';
    let label;
    if (bounds.min !== null && bounds.max !== null) label = `Ages ${bounds.min}–${bounds.max}`;
    else if (bounds.min !== null) label = `${bounds.min}+`;
    else label = `Under ${bounds.max + 1}`;
    // Keep "high-school students" as the label when that is the clearer audience.
    if (under18 !== 'no' && bounds.min === null) {
      const school = UNDER_18_TERMS.map((pattern) => pattern.exec(clean)).find(Boolean);
      if (school && bounds.max > 17) under18 = 'yes';
    }
    return { under18, label, minAge: bounds.min, maxAge: bounds.max, evidence: bounds.evidence };
  }

  const under = UNDER_18_TERMS.map((pattern) => pattern.exec(clean)).find(Boolean);
  if (under) {
    const evidence = under[0].trim();
    let label = 'Under 18';
    if (/high[\s-]?school|secondary[\s-]?school|primary|middle\s+school/i.test(evidence)) {
      label = 'High-school students';
    } else if (/teenager|minor|adolescent/i.test(evidence)) {
      label = 'Teenagers';
    }
    return { under18: 'yes', label, minAge: null, maxAge: 17, evidence };
  }

  const adult = ADULT_ONLY_TERMS.map((pattern) => pattern.exec(clean)).find(Boolean);
  if (adult) {
    return {
      under18: 'no',
      label: '18+',
      minAge: 18,
      maxAge: null,
      evidence: adult[0].trim(),
    };
  }

  if (NO_AGE_LIMIT.test(clean)) {
    return {
      under18: 'unknown',
      label: 'No age limit',
      minAge: null,
      maxAge: null,
      evidence: NO_AGE_LIMIT.exec(clean)?.[0] ?? 'no age limit',
    };
  }

  return { under18: 'unknown', label: null, minAge: null, maxAge: null, evidence: null };
}

/** Text fields that are available both before and after the item is stored. */
function itemText(item = {}) {
  return [
    item.title,
    item.summary,
    item.pageText,
    item.reason,
    item.eventDate,
    item.category,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Resolve an item's age policy, preferring an explicit stored/LLM verdict over
 * re-parsing the (possibly truncated) stored summary.
 */
export function ageProfile(item = {}) {
  const inferred = extractAgePolicy(itemText(item));
  if (item.under18 === 'yes' || item.under18 === 'no') {
    return {
      ...inferred,
      under18: item.under18,
      label: item.ageLabel || inferred.label,
    };
  }
  if (item.under18 === 'unknown') {
    return { ...inferred, under18: 'unknown', label: item.ageLabel || inferred.label };
  }
  return inferred;
}

/** Human sentence for the email and dashboard. */
export function describeAge(profile) {
  if (!profile || profile.under18 === 'unknown') return 'Age not stated — confirm under-18 eligibility';
  if (profile.under18 === 'yes') return `${profile.label ?? 'Under 18'} · under-18 eligible`;
  return `${profile.label ?? '18+'} · adults only`;
}

/* ------------------------------------------------------------------------ */
/* Format: online vs in person                                              */
/* ------------------------------------------------------------------------ */

const EVENT_NOUN =
  '(?:events?|conferences?|summits?|program(?:me)?s?|challenges?|fellowships?|internships?|exchanges?|forums?|competitions?|camps?|bootcamps?|courses?|sessions?|hackathons?|workshops?|trainings?|academ(?:y|ies)|cohorts?|meetings?|seminars?|edition)';

const ONLINE_TERMS = [
  new RegExp(`\\b(?:virtual|online|remote|digital)\\s+(?:only\\s+)?${EVENT_NOUN}\\b`, 'i'),
  /\b(?:held|conducted|run|delivered|hosted|organi[sz]ed|takes?\s+place|will\s+take\s+place|happens?)\s+(?:entirely\s+|fully\s+|completely\s+|exclusively\s+|100%\s+)?(?:online|virtually|remotely|on\s+zoom|via\s+zoom)\b/i,
  /\b(?:fully|entirely|completely|exclusively|100%)\s+(?:online|virtual|remote)\b/i,
  /\b(?:via|on|over)\s+(?:zoom|google\s+meet|microsoft\s+teams|ms\s+teams)\b/i,
  /\bno\s+(?:plane\s+tickets?|travel(?:ling)?|visas?)\s+(?:is\s+|are\s+)?(?:needed|required|necessary)\b/i,
  /\bfrom\s+(?:the\s+comfort\s+of\s+)?(?:your|their)\s+(?:own\s+)?homes?\b/i,
  /\b(?:format|mode|location|venue)\s*:\s*(?:online|virtual|remote)\b/i,
  /^\s*(?:virtual|online)\b/i,
];

const IN_PERSON_TERMS = [
  /\bin[\s-]person\b/i,
  /\bon[\s-]?site\b/i,
  /\bon\s+campus\b/i,
  /\bresidential\b/i,
  /\b(?:round[\s-]trip|return)\s+(?:flights?|air\s*(?:fare|tickets?)|travel)\b/i,
  /\b(?:air\s*(?:fare|tickets?)|flights?|travel\s+(?:costs?|expenses?|grant|allowance|stipend|support|reimbursement))\b/i,
  /\b(?:accommodation|lodging|housing|boarding)\b/i,
  /\bvisa\s+(?:support|fees?|assistance|invitation)\b/i,
  /\b(?:fully\s+funded|all[\s-]expenses?[\s-]paid)\s+(?:trip|travel|visit)\b/i,
  /\btrip\s+to\b/i,
  /\b(?:format|mode)\s*:\s*(?:in[\s-]person|on[\s-]?site|physical)\b/i,
];

const HYBRID_TERMS = /\bhybrid\b|\b(?:online|virtual)\s+(?:phase|stage|round|component)s?\b[^.]{0,80}\b(?:in[\s-]person|on[\s-]?site|residential|final|summit|camp)\b/i;

/**
 * Online, in person, hybrid, or unknown. An item counts as online only when it
 * says so and shows no sign of travel or a physical stage.
 * @returns {{format: 'online'|'in-person'|'hybrid'|'unknown', evidence: string|null}}
 */
export function detectDelivery(text) {
  const clean = String(text ?? '').replace(/\s+/g, ' ');
  if (!clean.trim()) return { format: 'unknown', evidence: null };
  const online = ONLINE_TERMS.map((re) => re.exec(clean)).find(Boolean);
  const inPerson = IN_PERSON_TERMS.map((re) => re.exec(clean)).find(Boolean);
  const hybrid = HYBRID_TERMS.exec(clean);
  if (hybrid || (online && inPerson)) {
    return { format: 'hybrid', evidence: (hybrid ?? online)[0].trim() };
  }
  if (online) return { format: 'online', evidence: online[0].trim() };
  if (inPerson) return { format: 'in-person', evidence: inPerson[0].trim() };
  return { format: 'unknown', evidence: null };
}

/* ------------------------------------------------------------------------ */
/* Education level                                                          */
/* ------------------------------------------------------------------------ */

const LEVEL_TERMS = {
  'high-school': [
    /\bhigh[\s-]?school(?:ers?)?\b(?!\s+(?:graduates?|diploma|certificate|leavers?|transcripts?|degree|completion))/i,
    /\bsecondary[\s-]school\s+(?:students?|pupils?)\b/i,
    /\b(?:grades?|years?)\s*(?:9|10|11|12)\b(?:\s*(?:-|–|to|or|and)\s*(?:10|11|12))?\s+(?:students?|pupils?)?/i,
    /\brising\s+(?:juniors?|seniors?|sophomores?)\b/i,
    /\b(?:a[\s-]levels?|ib|sixth[\s-]form)\s+(?:students?|pupils?)\b/i,
    /\bpupils?\b/i,
    /\bteen(?:ager)?s?\b/i,
    /\bminors?\b/i,
    /(?<!(?:medical|law|graduate|business|nursing|summer|winter|doctoral|dental|film|art)\s)\bschool\s+students?\b/i,
  ],
  undergraduate: [
    /\bundergraduates?\b/i,
    /\bbachelor'?s?\b/i,
    /\b(?:university|college)\s+students?\b/i,
    /\benrolled\s+(?:in|at)\s+(?:a\s+|an\s+)?(?:accredited\s+)?(?:university|college|higher\s+education)/i,
    /\bhigh[\s-]?school\s+(?:graduates?|leavers?)\b/i,
    /\b(?:completed|finished|hold\s+a)\s+(?:a\s+)?(?:high|secondary)[\s-]?school\b/i,
    /\bfirst[\s-]year\s+(?:university\s+)?students?\b/i,
  ],
  graduate: [
    /\bmaster'?s?\b/i,
    /\b(?:msc|m\.sc\.?|mba|llm|mph)\b/i,
    /\bpost[\s-]?graduates?\b/i,
    /\bgraduate\s+(?:students?|degree|program(?:me)?s?|studies)\b/i,
  ],
  phd: [
    /\bph\.?\s?d\.?\b/i,
    /\bdoctoral\b/i,
    /\bdoctorate\b/i,
    /\bpost[\s-]?docs?(?:toral)?\b/i,
  ],
  professional: [
    /\byoung\s+professionals?\b/i,
    /\b(?:early|mid)[\s-]career\b/i,
    /\bworking\s+professionals?\b/i,
    /\b\d+\+?\s*years?\s+of\s+(?:relevant\s+|professional\s+|work\s+)?(?:work\s+)?experience\b/i,
    /\brecent\s+graduates?\b/i,
    /\bjournalists?\b/i,
  ],
};

/**
 * Which education levels an opportunity is for. Titles are decisive: "PhD
 * Scholarship" means PhD even if the body mentions undergraduates in passing.
 * @returns {{levels: string[], evidence: string|null, source: 'title'|'text'|null}}
 */
export function detectLevels({ title = '', text = '' } = {}) {
  const scan = (value) => {
    const found = [];
    let evidence = null;
    for (const [level, patterns] of Object.entries(LEVEL_TERMS)) {
      const hit = patterns.map((re) => re.exec(value)).find(Boolean);
      if (hit) {
        found.push(level);
        evidence ??= hit[0].trim();
      }
    }
    return { found, evidence };
  };

  const fromTitle = scan(String(title));
  // "PhD student" in a title is decisive; "teen" alone is not a level claim.
  const decisive = fromTitle.found.filter((level) => level !== 'professional');
  if (decisive.length) return { levels: decisive, evidence: fromTitle.evidence, source: 'title' };

  const fromText = scan(String(text));
  if (fromText.found.length) {
    return { levels: fromText.found, evidence: fromText.evidence, source: 'text' };
  }
  return { levels: [], evidence: null, source: null };
}

/** Conference / summit / forum style event, as opposed to a degree scholarship. */
export function isConference(item = {}) {
  const category = String(item.category ?? '').toLowerCase();
  if (category.includes('conference') || category.includes('summit')) return true;
  // Titles only. Summaries routinely mention "conference" in unrelated posts,
  // which would sweep PhD programmes and scholarships into the conference filter.
  return CONFERENCE_TERMS.test(String(item.title ?? ''));
}

/** Broad display format, used for labels and filters. */
export function detectFormat(item = {}) {
  const category = String(item.category ?? '').toLowerCase();
  if (category.includes('conference')) return 'Conference';
  if (category.includes('summit')) return 'Summit';
  if (category.includes('fellowship')) return 'Fellowship';
  if (category.includes('scholarship')) return 'Scholarship';
  if (category.includes('internship')) return 'Internship';
  if (category.includes('exchange')) return 'Exchange';
  if (category.includes('grant')) return 'Grant';

  const text = [item.title, item.summary].filter(Boolean).join('\n');
  if (/\bsummit\b/i.test(text)) return 'Summit';
  if (/\bconference\b/i.test(text)) return 'Conference';
  if (/\bforum\b/i.test(text)) return 'Forum';
  if (/\bfellowship\b/i.test(text)) return 'Fellowship';
  if (/\bscholarship\b/i.test(text)) return 'Scholarship';
  if (/\binternship\b/i.test(text)) return 'Internship';
  if (/\bgrant\b/i.test(text)) return 'Grant';
  return 'Other';
}

/**
 * Should this item be included for a given audience?
 * `under18` is three-state; `strict` decides what happens to unknown ages.
 */
export function matchesAudience(item, { under18 = false, conferencesOnly = false, strict = false } = {}) {
  if (conferencesOnly && !isConference(item)) return false;
  if (!under18) return true;
  const profile = ageProfile(item);
  if (profile.under18 === 'no') return false;
  if (strict && profile.under18 !== 'yes') return false;
  return true;
}
