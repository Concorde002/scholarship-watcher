/**
 * What an official page says about its application window, in English or Polish.
 *
 * The answer drives "just opened" alerts, so a wrong "open" is worse than no
 * answer: negated ("no applications open at this time"), future ("will open on
 * 1 December") and boilerplate ("Apply now" buttons that never go away) wording
 * is told apart from a real "applications are open".
 */
import { isAmbiguousDate, isYearless, parseDateIn } from './analyze.js';
import { collapseWhitespace, dateKey, daysUntil, fold } from './util.js';

const EN_MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const PL_MONTHS = [
  ['stycznia', 'styczniu', 'styczen'],
  ['lutego', 'lutym', 'luty'],
  ['marca', 'marcu', 'marzec'],
  ['kwietnia', 'kwietniu', 'kwiecien'],
  ['maja', 'maju', 'maj'],
  ['czerwca', 'czerwcu', 'czerwiec'],
  ['lipca', 'lipcu', 'lipiec'],
  ['sierpnia', 'sierpniu', 'sierpien'],
  ['wrzesnia', 'wrzesniu', 'wrzesien'],
  ['pazdziernika', 'pazdzierniku', 'pazdziernik'],
  ['listopada', 'listopadzie', 'listopad'],
  ['grudnia', 'grudniu', 'grudzien'],
];
const SEASONS = { winter: 1, spring: 3, summer: 6, fall: 9, autumn: 9, wiosna: 3, latem: 6, jesienia: 9, zima: 1 };

const APP = '(?:applications?|application\\s+(?:form|portal|period|process|window)|registrations?|submissions?|entries|admissions?|nominations?)';
const GAP = '(?:[^.!?]|\\d\\.)';
const PL_APP = '(?:nabor|rekrutacj[aei]|rejestracj[aei]|zapisy|zgloszenia|aplikacje|formularz(?:\\s+zgloszeniowy)?)';

/** Each rule: kind + pattern. Order matters only for matches starting at the same place. */
const RULES = [
  // Not open (must win over the "open" wording it contains).
  ['closed', `\\b(?:there\\s+are\\s+)?(?:currently\\s+)?no\\s+(?:open\\s+)?(?:applications?|calls?|positions?|programs?|programmes?)\\s+(?:are\\s+)?(?:currently\\s+)?(?:open|available|being\\s+accepted)\\b`],
  ['closed', `\\b${APP}\\b${GAP}{0,60}?\\b(?:is|are|has|have)\\s+(?:now\\s+|currently\\s+|officially\\s+|already\\s+)?(?:closed|ended|passed|concluded)\\b`],
  ['closed', `\\b(?:is|are)\\s+(?:not(?!\\s+yet)|no\\s+longer)\\s+(?:currently\\s+|now\\s+)?(?:open|accepting|taking)\\b`],
  ['closed', `\\bno\\s+longer\\s+accepting\\b|\\bnot\\s+currently\\s+(?:open|accepting)\\b|\\bapplications?\\s+closed\\b|\\bapplication\\s+(?:period|window)\\s+closed\\b|\\bdeadline\\s+has\\s+passed\\b`],
  ['closed', `\\b${PL_APP}\\b${GAP}{0,60}?\\b(?:zakonczon[aeyo]|zamkniet[aeyo]|zakonczyl[aoy]?(?:\\s+sie)?|dobiegl[aoy]?\\s+konca)\\b|\\b(?:zakonczylismy|zakonczono)\\s+(?:juz\\s+)?${PL_APP}`],
  // Will open. "Not yet open" is a promise, not a closed door.
  ['opening', `\\b(?:(?:is|are)\\s+)?not\\s+yet\\s+(?:open|accepting|taking)\\b`],
  ['opening', `\\b${APP}\\b${GAP}{0,80}?(?:\\bwill\\s+(?:be\\s+)?(?:re-?\\s?)?(?:open(?:ed|ing)?|launch(?:ed)?|begin|start|go\\s+live)|\\bto\\s+(?:re-?\\s?)?open)\\b`],
  ['opening', `\\b(?:opens?|opening|reopens?|launches)\\s+(?:up\\s+)?(?:again\\s+)?(?:on|in|at\\s+the\\s+(?:start|beginning|end)\\s+of|from|this|next|early|mid|late)\\b`],
  ['opening', `\\b${PL_APP}\\b${GAP}{0,60}?\\b(?:rozpoczni[ea]\\s*(?:sie)?|rozpoczn[ae]|rusz[ay]|wystartuj[ea]|startuj[ea]|zostani[ea]\\s+otwart[aey]|bedzie\\s+otwart[aey]|bedzie\\s+mozliw[aey]|planowan[aey])\\b`],
  // Open now.
  ['open', `\\b${APP}\\b(?:\\s+(?:for|to)\\s+${GAP}{0,60}?)?\\s+(?:is|are|have|has)\\s+(?:now\\s+|currently\\s+|officially\\s+|still\\s+)*(?:been\\s+)?(?:open(?:ed)?(?!\\s+to\\b)|live|being\\s+accepted)\\b`],
  ['opening', `\\b${APP}\\s+(?:for\\s+${GAP}{0,60}?\\s+)?(?:re-?)?opens?\\b(?!\\s+(?:now|until|through|till|to|for)\\b)`],
  ['open', `\\b(?:now|currently)\\s+(?:open(?!\\s+to\\b)|accepting)\\b(?:\\s+(?:for\\s+)?${APP})?|\\b${APP}\\s+(?:now\\s+)?(?:open\\s+now|now\\s+open|open\\s+until|open\\s+through)\\b|\\bwe\\s+are\\s+(?:now\\s+)?accepting\\s+applications\\b|\\b${APP}\\s+opened\\b`],
  ['open', `\\b(?:trwa|trwaja|ruszyl[aoy]?|rozpoczelismy|wystartowal[aoy]?)\\s+(?:[a-z]+\\s+){0,2}${PL_APP}|\\b${PL_APP}\\b${GAP}{0,50}?\\b(?:trwa|trwaja|(?:jest|sa)\\s+(?:juz\\s+)?otwart[aey]|otwart[aey]|ruszyl[aoy]?|wystartowal[aoy]?|rozpoczet[aey])\\b|\\bprzyjmujemy\\s+(?:zgloszenia|aplikacje|wnioski)\\b|\\bzgloszenia\\s+(?:sa\\s+)?przyjmowane\\b`],
  // Boilerplate: only counts together with a future deadline.
  ['weak', `\\bapply\\s+(?:now|today|here|online)\\b|\\bregister\\s+(?:now|today|here)\\b|\\bstart\\s+your\\s+application\\b|\\baplikuj\\b|\\bzarejestruj\\s+sie\\b|\\bzglos\\s+sie\\b`],
].map(([kind, source]) => ({ kind, re: new RegExp(source, 'gi') }));

const MONTH_WORD = `(?:${[...EN_MONTHS, ...PL_MONTHS.map((names) => names[0]), ...EN_MONTHS.map((name) => name.slice(0, 3)), 'sept'].join('|')})\\b\\.?`;
const DAY = '\\d{1,2}(?:st|nd|rd|th)?';
const ONE_DATE = `(?:20\\d{2}-\\d{2}-\\d{2}|${DAY}\\.?\\s+(?:of\\s+)?${MONTH_WORD}(?:,?\\s*20\\d{2})?|${MONTH_WORD}\\s+${DAY}\\b(?:,?\\s*20\\d{2})?|\\d{1,2}[./]\\d{1,2}(?:[./]20\\d{2})?)`;
const FIRST_DATE = new RegExp(ONE_DATE, 'i');
const UNTIL = '(?:do|to|and|until|through|till|-|–|—)';
const WINDOWS = [
  `\\b(?:od|from|between)\\s+(?:dnia\\s+|the\\s+)?(${ONE_DATE}|${DAY})\\s*(?:r\\.|roku)?\\s*${UNTIL}\\s*(?:dnia\\s+|the\\s+)?(${ONE_DATE})`,
  `(${ONE_DATE})\\s*[-–—]\\s*(${ONE_DATE})`,
].map((source) => new RegExp(source, 'i'));
const STARTS = new RegExp(`\\b(?:od|from)\\s+(?:dnia\\s+)?${ONE_DATE}`, 'i');
const ENDS = new RegExp(`\\b(?:until|till|through|do)\\s+(?:dnia\\s+)?(${ONE_DATE})`, 'i');
/** Words that turn a date range into the dates of the program itself. */
const PROGRAM_WORDS = /\b(?:camp|program\w*|course|session|held|runs?|takes\s+place|for\s+the|oboz\w*|odbed\w+|event)\b/i;

const hasYear = (text) => /20\d{2}/.test(text);

/** An application window written right after the phrase: "trwa od 1 marca do 30 kwietnia 2027". */
function windowAfter(clean, match, now) {
  const region = clean.slice(match.index, match.end + 100).split(/[!?]|\.\s+(?=[A-Z])/)[0];
  const found = WINDOWS.map((re) => re.exec(region)).find(Boolean);
  if (!found || found.index > match.text.length + 30 || PROGRAM_WORDS.test(region.slice(match.text.length, found.index))) return null;
  const [, from, to] = found;
  const read = (text, year) => parseDateIn(/^\d{1,2}[./]\d{1,2}$/.test(text) ? `${text}.${year}` : text, now);
  const end = read(to, now.getFullYear());
  if (!end) return null;
  const endYear = Number(end.slice(0, 4));
  let start = /^\d{1,2}(?:st|nd|rd|th)?$/i.test(from) ? `${end.slice(0, 8)}${String(parseInt(from, 10)).padStart(2, '0')}` : read(from, endYear);
  if (!start) return null;
  // "od 1 grudnia do 30 stycznia 2027": the start takes its year from the end.
  if (!hasYear(from)) start = `${endYear}${start.slice(4)}`;
  if (!hasYear(from) && start > end) start = `${endYear - 1}${start.slice(4)}`;
  return { start, end, dated: hasYear(from) || hasYear(to) };
}

/** "in January", "early March 2027", "jesienią 2027" → {date: first of month, approx}. */
function monthIn(text, now, reach = 45) {
  const lower = text.toLowerCase();
  let month = 0;
  let at = Infinity;
  EN_MONTHS.forEach((name, index) => {
    const found = lower.search(new RegExp(`\\b(?:${name}|${name.slice(0, 3)}\\.?)\\b`));
    if (found >= 0 && found < at && !(name === 'may' && /\bmay\s+(?:be|not|apply|also|have)\b/.test(lower))) {
      at = found;
      month = index + 1;
    }
  });
  PL_MONTHS.forEach((names, index) => {
    const found = lower.search(new RegExp(`\\b(?:${names.join('|')})\\b`));
    if (found >= 0 && found < at) {
      at = found;
      month = index + 1;
    }
  });
  if (!month) {
    for (const [name, value] of Object.entries(SEASONS)) {
      const found = lower.search(new RegExp(`\\b${name}\\b`));
      if (found >= 0 && found < at) {
        at = found;
        month = value;
      }
    }
  }
  if (!month || at > reach) return null;
  const explicit = Number(lower.slice(at).match(/\b(20\d{2})\b/)?.[1]) || null;
  const thisMonth = now.getMonth() + 1;
  const year = explicit ?? (month >= thisMonth ? now.getFullYear() : now.getFullYear() + 1);
  const part = lower.slice(Math.max(0, at - 14), at);
  const day = /\b(?:late|end\s+of|koniec|koncem|pod\s+koniec)\b/.test(part) ? 20 : /\b(?:mid|middle|polowie)\b/.test(part) ? 15 : 1;
  return { date: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`, approx: true, explicitYear: Boolean(explicit) };
}

/** The date right after (or right before, as in "January 4: applications open") an "opens" phrase. */
function openingDate(clean, match, now, deadlines) {
  // Include the matched words: "opens in January" ends the match before the month.
  const after = clean.slice(match.index, match.index + match.text.length + 70).split(/[!?]|\.\s+(?=[A-Z])/)[0];
  const cut = after.search(/\b(?:clos(?:e|es|ing)|deadline|due|until|do\s+dnia)\b/i);
  const usable = cut > 8 ? after.slice(0, cut) : after;
  // The first date is the opening one: "opens December 1 and the event is from 3 to 5 May 2027".
  const first = FIRST_DATE.exec(usable)?.[0];
  const source = first && parseDateIn(first, now) ? first : usable;
  const exact = /\d/.test(source) ? parseDateIn(source, now) : null;
  if (exact) {
    if (!isYearless(source)) return { date: exact, approx: false };
    // A yearless "1 December" read on 26 December is this year's, already gone, not next year's.
    const lastYear = `${Number(exact.slice(0, 4)) - 1}${exact.slice(4)}`;
    const ago = -(daysUntil(lastYear, now) ?? -999);
    // A window cannot open after it closes, so a deadline before the guess settles it.
    if (ago >= 0 && (ago <= 60 || (deadlines.length && deadlines[0] < exact))) return { date: lastYear, approx: false };
    // Most of a year away is a guess, and a guess is never shown as a date.
    return (daysUntil(exact, now) ?? 999) <= 200 ? { date: exact, approx: false } : { unsure: true };
  }
  const month = monthIn(usable, now, match.text.length + 45);
  if (month) return month;
  const before = clean.slice(Math.max(0, match.index - 28), match.index);
  if (/\d{1,2},?\s*(?:20\d{2})?\s*[:–-]\s*$/.test(before)) {
    const exactBefore = parseDateIn(before, now);
    if (exactBefore) return { date: exactBefore, approx: false };
  }
  return null;
}

const DEADLINE_WORDS =
  /(deadline|apply\s+by|applications?\s+(?:close|closes|due|must\s+be\s+(?:received|submitted))|(?:is|are)\s+due|due\s+(?:date|by)|closing\s+date|clos(?:es?|ing)\s+(?:on\s+)?(?=\d|[A-Z][a-z]{2,8}\s+\d)|submit(?:ted)?\s+by|no\s+later\s+than|regular\s+decision|early\s+(?:decision|action)|open\s+until|termin\s+(?:zgloszen|nadsylania|skladania|rejestracji|aplikowania|przyjmowania)|(?:zgloszenia|wnioski|aplikacje|prace|rejestracja|rekrutacja|nabor|zapisy)\s+(?:[a-z]+\s+){0,4}do\b|do\s+dnia\b)/gi;

/** Deadlines that are not the application deadline: offers, payments, decisions. */
const NOT_APPLICATION =
  /\b(?:accept|decline|commit|confirm(?:ation)?|enrol(?:l)?(?:ment)?|deposit|pay(?:ment)?|tuition|withdraw(?:al)?|refund|notified|notification|decision\s+release|decisions?\s+(?:are\s+)?(?:released|sent)|financial\s+aid\s+by|results?|housing|visa|travel|arrival|check[\s-]?in|move[\s-]?in|registration\s+for\s+classes|wynik(?:i|ow)|ogloszeni[ea])\b/i;

const DATE_WITH_YEAR =
  /\b(?:20\d{2}-\d{2}-\d{2}|\d{1,2}[./]\d{1,2}[./]20\d{2}|\d{1,2}(?:st|nd|rd|th)?\.?\s+[A-Za-z]{3,12},?\s*20\d{2}|[A-Za-z]{3,9}\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s*20\d{2})/;

/**
 * Future application deadlines on a page, best first: dates labelled as an
 * application deadline beat a bare "deadline", and offer/payment/decision and
 * opening dates are ignored ("Deadlines: January 4, 2027: Applications open").
 */
export function futureDeadlines(text, now = new Date()) {
  return scanDeadlines(text, now, (days) => days >= 0 && days <= 420);
}

/** The application deadline that went by in the last months, for a page that still says "open". */
function pastDeadline(text, now) {
  return scanDeadlines(text, now, (days) => days < 0 && days >= -200).at(-1) ?? null;
}

function scanDeadlines(text, now, wanted) {
  const clean = fold(collapseWhitespace(text));
  const strong = new Set();
  const weak = new Set();
  DEADLINE_WORDS.lastIndex = 0;
  let match;
  let guard = 0;
  while ((match = DEADLINE_WORDS.exec(clean)) !== null && guard < 60) {
    guard += 1;
    const after = clean.slice(match.index, match.index + 120);
    const before = clean.slice(Math.max(0, match.index - 45), match.index);
    // Only explicit-year dates: a yearless date on an official page is usually last year's.
    const found = DATE_WITH_YEAR.exec(after);
    if (!found) continue;
    // Only the words between the keyword and its date describe what the date is for.
    const label = after.slice(0, found.index);
    if (NOT_APPLICATION.test(label) || NOT_APPLICATION.test(before.split(/[.;:]/).pop() ?? '')) continue;
    if (/\b(?:rozpocz|rusz|startuj|otwar)/i.test(label)) continue;
    if (/\bopens?\b/i.test(label.slice(match[0].length)) && !/\bopen\s+until\b/i.test(label)) continue;
    const tail = after.slice(found.index + found[0].length, found.index + found[0].length + 40);
    if (/^\s*[:–-]?\s*(?:applications?|registration|portal)?\s*(?:will\s+)?opens?\b/i.test(tail)) continue;
    const date = parseDateIn(found[0], now);
    if (!date) continue;
    const days = daysUntil(date, now);
    if (days === null || !wanted(days)) continue;
    const isApplication =
      /\bapplication|\bapply|\bregular\s+decision|\bearly\s+(?:decision|action)|\bsubmi|zgloszen|wniosk|aplikac|rekrutac|rejestrac|nabor|\bprac/i.test(`${before.slice(-30)} ${label}`);
    (isApplication ? strong : weak).add(date);
  }
  return [...(strong.size ? strong : weak)].sort();
}

/** Latest program year the page talks about, ignoring copyright lines. */
export function latestYear(text, now = new Date()) {
  const clean = fold(collapseWhitespace(text)).replace(/(?:©|\(c\)|copyright|all\s+rights\s+reserved)[^.]{0,20}20\d{2}(?:\s*[-–]\s*20\d{2})?/gi, ' ');
  const limit = now.getFullYear() + 2;
  let best = null;
  for (const [, value] of clean.matchAll(/\b(20[2-3]\d)\b/g)) {
    const year = Number(value);
    if (year <= limit && (best === null || year > best)) best = year;
  }
  return best;
}

/** The newest year in these words; "2026-27" and "2026/27" also name 2027. */
function newestYear(text) {
  const years = [...text.matchAll(/\b(20\d{2})\b/g)].map((m) => Number(m[1]));
  for (const [, year, short] of text.matchAll(/\b(20\d{2})\s?[/–-]\s?(\d{2})(?![\d]|-\d)/g)) {
    if (Number(short) === (Number(year) + 1) % 100) years.push(Number(year) + 1);
  }
  return years.length ? Math.max(...years) : null;
}

/**
 * Signals on one official page.
 * @returns {{signal: 'open'|'opening'|'closed'|'weak-open'|null, opensOn: string|null, opensApprox: boolean, deadline: string|null, deadlines: string[], deadlineApprox: boolean, pastDeadline: string|null, snippet: string|null, year: number|null}}
 */
export function readOfficialPage(text, now = new Date()) {
  const clean = fold(collapseWhitespace(text));
  const today = dateKey(now);
  const deadlines = futureDeadlines(clean, now);

  const matches = [];
  for (const { kind, re } of RULES) {
    re.lastIndex = 0;
    let match;
    let guard = 0;
    while ((match = re.exec(clean)) !== null && guard < 12) {
      guard += 1;
      matches.push({ kind, index: match.index, end: match.index + match[0].length, text: match[0] });
      if (match.index === re.lastIndex) re.lastIndex += 1;
    }
  }
  // Overlaps: rules are listed strictest first, so an earlier rule owns the words.
  const owned = [];
  for (const match of matches) {
    if (!owned.some((other) => match.index < other.end && match.end > other.index)) owned.push(match);
  }
  owned.sort((a, b) => a.index - b.index);

  const readings = [];
  for (const match of owned) {
    let { kind } = match;
    // "Once the application is open, we suggest..." says nothing about today.
    const lead = clean.slice(Math.max(0, match.index - 30), match.index);
    if (/\b(?:once|when|if|after|until|before|whether|gdy|kiedy|jesli|jezeli|po)\s+(?:[a-z]+\s+){0,2}$/i.test(lead)) continue;
    let opens = null;
    let end = null;
    const span = kind === 'opening' || kind === 'open' ? windowAfter(clean, match, now) : null;
    if (span?.dated && span.end < today) kind = 'closed';
    else if (span) {
      kind = span.start > today ? 'opening' : 'open';
      if (kind === 'opening') opens = { date: span.start, approx: !span.dated };
      else if (span.dated) opens = { date: span.start, approx: false };
      if (span.dated) end = span.end;
    } else if (kind === 'opening' || kind === 'open') {
      opens = openingDate(clean, match, now, deadlines);
      if (opens?.unsure) {
        if (kind === 'opening') continue;
        opens = null;
      }
      const starts = STARTS.test(clean.slice(Math.max(match.index, match.end - 6), match.end + 40));
      // "Open until 1 December 2026" with no start date: that window is over.
      // Only in the same sentence, and not over a later deadline: "early bird until 1 December" closes nothing.
      const until = ENDS.exec(clean.slice(match.index, match.end + 45).split(/[!?]|\.\s+(?=[A-Z])/)[0])?.[1];
      if (kind === 'open' && !starts && !deadlines.length && until && hasYear(until) && (parseDateIn(until, now) ?? today) < today) {
        kind = 'closed';
        opens = null;
      } else if (kind === 'open' && starts && opens && !opens.approx && opens.date > today) kind = 'opening';
      else if (kind === 'opening') {
        if (!opens && !/\b(?:will|soon|zostan|bedzie|rozpocz|rusz|start|not\s+yet)/i.test(match.text)) continue; // "opens doors"
        // "Applications open December 1, 2026" read on 26 December: it is open.
        if (opens && !opens.approx && opens.date <= today) {
          if ((daysUntil(opens.date, now) ?? -999) < -240) continue; // an old cycle's sentence
          kind = 'open';
        } else if (opens?.approx && opens.date.slice(0, 7) < today.slice(0, 7)) continue;
        else if (opens?.approx && !opens.explicitYear) {
          // "Opens at the beginning of November", read in December, describes the window we are in.
          const ago = (now.getMonth() + 1 - Number(opens.date.slice(5, 7)) + 12) % 12;
          if (ago >= 1 && ago <= 4) {
            if (!deadlines.length) continue;
            kind = 'open';
            opens = null;
          }
        }
      } else if (opens && opens.date > today && !opens.approx) {
        opens = null; // "are open until 12 March": that date is a deadline, not an opening
      }
    }
    const around = clean.slice(Math.max(0, match.index - 50), match.end + 50);
    const newest = newestYear(around);
    // Last year's words still count when they give a recent opening day ("opened on December 1, 2026").
    const recent = opens && !opens.approx && opens.date <= today && (daysUntil(opens.date, now) ?? -999) >= -240;
    if (newest !== null && newest < now.getFullYear() && !(recent && newest === now.getFullYear() - 1)) continue; // "2024 applications are closed"
    readings.push({ kind, opens, end, snippet: clean.slice(Math.max(0, match.index - 40), match.end + 60).trim() });
  }

  const pick = (kind) => readings.find((reading) => reading.kind === kind) ?? null;
  const open = pick('open');
  const opening = pick('opening');
  const closed = pick('closed');
  const weak = pick('weak');
  const datedOpening = readings.find((reading) => reading.kind === 'opening' && reading.opens) ?? null;

  // The first clear statement on the page wins; "closed" gives way to a dated next opening.
  let best = null;
  for (const reading of readings) {
    if (reading.kind === 'weak') continue;
    best = reading;
    break;
  }
  if (best?.kind === 'closed' && datedOpening) best = datedOpening;
  if (best?.kind === 'closed' && open && deadlines.length) best = open;
  if (best?.kind === 'opening' && !best.opens && datedOpening) best = datedOpening;
  // An exact future opening date is stronger than an undated "is open".
  if (best?.kind === 'open' && !best.opens && datedOpening && !datedOpening.opens.approx) best = datedOpening;
  if (best?.kind === 'opening' && best.opens?.approx && open && deadlines.length) best = open;
  if (!best && weak) best = weak;

  let signal = best?.kind ?? null;
  if (signal === 'weak') signal = deadlines.length ? 'open' : 'weak-open';
  if (signal === 'closed' && deadlines.length && !closed.snippet.match(/\b(?:no\s+longer|closed|zakoncz|zamkniet)/i)) signal = null;
  const opens = signal === 'opening' ? best.opens ?? null : signal === 'open' ? best.opens ?? open?.opens ?? null : null;
  const deadline = (signal && best?.end) || (deadlines[0] ?? null);

  return {
    signal,
    opensOn: opens?.date ?? null,
    opensApprox: Boolean(opens?.approx),
    deadline,
    deadlines: deadline && !deadlines.includes(deadline) ? [...deadlines, deadline].sort() : deadlines,
    deadlineApprox: Boolean(deadline) && isAmbiguousDate(clean, deadline),
    pastDeadline: deadline ? null : pastDeadline(clean, now),
    snippet: best?.snippet ?? null,
    year: latestYear(clean, now),
  };
}

/**
 * The parts of a page worth showing a model: sentences around application
 * words and dates, in page order, up to `max` characters.
 */
export function relevantText(text, max = 3200) {
  const clean = collapseWhitespace(text);
  if (clean.length <= max) return clean;
  const folded = fold(clean);
  const re = /\b(?:appl(?:y|ication|ications|icants)|deadline|open(?:s|ing|ed)?|clos(?:e|es|ed|ing)|regist(?:er|ration)|submit|submission|eligib\w+|dates?|20[23]\d|rekrutacj\w*|nabor\w*|zgloszeni\w*|termin\w*|harmonogram\w*|rejestracj\w*)\b/gi;
  const spans = [[0, 300]];
  for (const match of folded.matchAll(re)) {
    const from = Math.max(0, match.index - 110);
    const to = Math.min(clean.length, match.index + 170);
    const last = spans.at(-1);
    if (from <= last[1] + 20) last[1] = Math.max(last[1], to);
    else spans.push([from, to]);
  }
  // Densest spans first when there is too much, then back to page order.
  const score = ([from, to]) => (folded.slice(from, to).match(/\b(?:20[23]\d|deadline|opens?|closed?|termin|nabor|rekrutacj)\w*/gi) ?? []).length / Math.sqrt(to - from);
  const chosen = [];
  let used = 0;
  for (const span of [...spans].sort((a, b) => score(b) - score(a))) {
    const size = Math.min(span[1] - span[0], 900);
    if (used + size > max) continue;
    chosen.push([span[0], span[0] + size]);
    used += size;
  }
  return chosen.sort((a, b) => a[0] - b[0]).map(([from, to]) => clean.slice(from, to).trim()).join(' … ');
}

/**
 * True when the page really shows this calendar day (any common way of writing it).
 * A year written next to it must be the same one; `needYear` also demands that there is one.
 */
export function pageHasDate(text, iso, { needYear = false } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso ?? ''))) return false;
  const clean = fold(collapseWhitespace(text)).toLowerCase();
  const [y, m, d] = iso.split('-').map(Number);
  const names = [EN_MONTHS[m - 1], EN_MONTHS[m - 1].slice(0, 3), ...PL_MONTHS[m - 1]].join('|');
  const day = `0?${d}`;
  const patterns = [
    `\\b${y}-0?${m}-${day}\\b`,
    `\\b${day}[./]\\s?0?${m}[./]\\s?(?:${y}|${String(y).slice(2)})\\b`,
    `\\b0?${m}/${day}/(?:${y}|${String(y).slice(2)})\\b`,
  ];
  if (patterns.some((pattern) => new RegExp(pattern).test(clean))) return true;
  const written = [`\\b${day}(?:st|nd|rd|th)?\\.?\\s+(?:of\\s+)?(?:${names})\\b\\.?`, `\\b(?:${names})\\b\\.?\\s+${day}(?:st|nd|rd|th)?\\b`];
  return written.some((pattern) =>
    [...clean.matchAll(new RegExp(`${pattern}(?:,?\\s*(20\\d{2}))?`, 'g'))].some(([, year]) => (year ? Number(year) === y : !needYear)),
  );
}

const CLOSING_DATE = new RegExp(`\\b(?:(?:until|till|through|deadline|by|close[sd]?|closing|termin\\w*)\\b[^.;!?\\d]{0,30}?|do\\s+(?:dnia\\s+)?)(${DATE_WITH_YEAR.source})`, 'gi');

/** True when the quote itself gives a last day that has gone by, and no later one. */
function quoteIsOver(quote, today, now) {
  const clean = fold(collapseWhitespace(quote));
  // Only a date that follows a closing word is a last day: "opened on 1 December. Apply by 15 January" is not over.
  const dates = [...clean.matchAll(CLOSING_DATE)].map(([, found]) => parseDateIn(found, now)).filter(Boolean);
  return dates.length > 0 && dates.every((date) => date < today);
}

/** Keep a model's reading only when its quote is on the page and its dates are too. */
export function trustedReading(answer, text, now = new Date()) {
  if (!answer || typeof answer !== 'object') return null;
  const signal = { open: 'open', opening: 'opening', 'not-open-yet': 'opening', closed: 'closed' }[String(answer.status ?? '').toLowerCase()] ?? null;
  if (!signal) return null;
  const norm = (value) => fold(collapseWhitespace(value)).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const quote = norm(String(answer.quote ?? ''));
  if (quote.length < 12 || !norm(text).includes(quote.slice(0, 160))) return null;
  const today = dateKey(now);
  const usable = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(String(iso ?? '')) && (daysUntil(iso, now) ?? 999) <= 420 ? iso : null);
  let deadline = usable(answer.deadline);
  // "Open" with a last day behind us, given or quoted, is closed.
  // Only a later deadline the page really shows outweighs a quoted last day.
  const later = deadline && deadline >= today && pageHasDate(text, deadline, { needYear: true });
  if (signal === 'open' && !later && ((deadline && deadline < today) || quoteIsOver(String(answer.quote), today, now))) {
    return { signal: 'closed', opensOn: null, opensApprox: false, deadline: null, snippet: String(answer.quote) };
  }
  // A day written without its year cannot confirm which year it closes.
  if (deadline && (deadline < today || !pageHasDate(text, deadline, { needYear: true }))) deadline = null;
  let opensOn = usable(answer.opensOn);
  let opensApprox = false;
  if (opensOn && !pageHasDate(text, opensOn)) {
    const month = monthIn(fold(String(answer.quote ?? '')), now, 400);
    if (month && month.date.slice(0, 7) === opensOn.slice(0, 7)) opensApprox = true;
    else opensOn = null;
  }
  if (signal === 'opening' && opensOn && opensOn <= today && !opensApprox) return { signal: 'open', opensOn, opensApprox, deadline, snippet: String(answer.quote) };
  if (signal === 'open' && opensOn && opensOn > today) return null; // contradicts itself
  return { signal, opensOn, opensApprox, deadline, snippet: String(answer.quote) };
}

/* ------------------------------------------------------------------------ */
/* Is a known date still on the page?                                       */
/* ------------------------------------------------------------------------ */

const MONTH_WORDS = [
  'jan(?:uary|uar)?|stycz(?:nia|en)?', 'feb(?:ruary|ruar)?|lut(?:ego|y)?', 'mar(?:ch|ca|zec)?|marz', 'apr(?:il)?|kwie(?:tnia|cien)?', 'may|maja?|mai', 'june?|juni|czerw(?:ca|iec)?',
  'july?|juli|lip(?:ca|iec)?', 'aug(?:ust)?|sierp(?:nia|ien)?', 'sept?(?:ember)?|wrzes(?:nia|ien)?', 'oct(?:ober)?|okt(?:ober)?|pazdziernika?', 'nov(?:ember)?|listopada?', 'dec(?:ember)?|dez(?:ember)?|grud(?:nia|zien)?',
];

/** Does the text print this day (YYYY-MM-DD), in any common spelling, and not with another year? */
export function printsDate(text, iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso ?? '')) return false;
  const [year, month, day] = iso.split('-').map(Number);
  const clean = fold(String(text ?? '')).replace(/[\u2013\u2014]/g, '-');
  const d = `0?${day}(?:st|nd|rd|th)?`;
  const other = '\\d{1,2}(?:st|nd|rd|th)?';
  const m = `(?:${MONTH_WORDS[month - 1]})\\b\\.?`;
  const words = new RegExp(`(?<![\\d.])(?:${d}(?:\\s*(?:-|to|do|and|&)\\s*${other})?|${other}\\s*(?:-|to|do|and|&)\\s*${d})(?:\\s+of)?\\s*,?\\s*${m}|\\b${m}\\s*(?:the\\s+)?(?:${d}|${other}\\s*(?:-|to|and|&)\\s*${d})(?!\\d|:\\d)`, 'gi');
  for (const match of clean.matchAll(words)) {
    const stated = /^\s*(?:,|\.|r\.)?\s*((?:19|20)\d\d)\b/.exec(clean.slice(match.index + match[0].length));
    if (!stated || Number(stated[1]) === year) return true;
  }
  const mm = `0?${month}`;
  const dd = `0?${day}`;
  const yy = `(?:${year}|${String(year).slice(2)})`;
  return new RegExp(`(?<!\\d)(?:${year}[-./]${mm}[-./]${dd}|${dd}[-./]\\s?${mm}[-./]\\s?${yy}|${mm}/${dd}/${yy})(?!\\d)`).test(clean);
}

const EXTENDED = /\b(?:(?:deadline|date|applications?|registration)\w*\s+(?:(?:has|have|was|is|are)\s+)?(?:been\s+)?(?:now\s+)?extended|extended\s+(?:the\s+)?(?:application\s+)?(?:deadline|until|to\b)|new\s+deadline|przedluz\w+|nowy\s+termin)/i;

/** The page says the closing date moved. */
export function saysExtended(text) {
  return EXTENDED.test(fold(String(text ?? '')));
}
