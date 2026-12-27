/**
 * Worth a place in the email, or only on the dashboard?
 *
 * The watcher reads everything, so it also finds poetry prompts, zoo volunteering
 * and card-drawing contests. They fit your age and passport, but not you. Nothing
 * is thrown away: what falls short here is listed under "Smaller finds" on the
 * dashboard, and the email says how many there are.
 */
import { isEstimatedDeadline } from './analyze.js';
import { profileCodes } from './profile.js';
import { daysUntil, fold } from './util.js';

const ARTS =
  /\b(?:poet\w*|poem\w*|poez\w*|poetyck\w*|recyta\w*|literack\w*|literary|fiction|short stor\w*|playwrit\w*|play contest|theat\w*|teatr\w*|drama\b|shakespeare|haiku|plastyczn\w*|drawing|painting|rysun\w*|malar\w*|pastel\w*|illustrat\w*|art (?:contest|competition|exhibition|award)|arts?\b(?=.{0,30}\b(?:contest|competition|exhibition))|fine arts|juried|artist\w*|artistes?|photo\w*|fotogra\w*|film\w*|cinema|video festival|music\w*|muzyczn\w*|vocal|wokaln\w*|singing|piosenk\w*|choir|composition competition|jazz|ellington|dance|taniec|taneczn\w*|fashion|couture|postcard|greeting[\s-]card|card contest|handwritten|kartk\w*|calligraph\w*|ceramic\w*|sculpt\w*|kulinarn\w*|cook\w*|kucharz\w*|gastronom\w*|football|pilk\w* nozn\w*|sportow\w*|chess\b|szach\w*|reading (?:marathon|nation|movement))/i;
const LOCAL_SERVICE = /\b(?:volunteer\w*|wolontari\w*|ambassador\w*|zoo\b|library|museum guides?|youth (?:council|panel|advisory))/i;
const PAID_TRIP = /\b(?:travel|flights?|airfare|trip|costs? covered|all (?:costs|expenses)|fully[\s-]funded|full scholarship|accommodation|room and board|board and lodging|residential|stipend|wyjazd|podroz\w*|zakwaterowan\w*|noclegi?)\b/i;
const MONEY = /(?:(?:US|CA|AU)?\$|€|£|usd|eur|gbp|pln|zł|zl)\s?(\d[\d .,]*)(k\b)?|(\d[\d .,]*)(k\b)?\s?(?:usd|eur|gbp|pln|zł|zl|€|£|\$|euros?|dollars)/gi;
const RATE = { pln: 0.25, zł: 0.25, zl: 0.25 };
const SPECIAL_GROUP = /\b(?:people|persons|students|pupils|young people|osob\w*|uczni\w*)\s+(?:with|living with|z)\s+(?:a\s+|an?\s+)?(?:certified\s+|orzeczon\w*\s+)?(?:disabilit\w*|niepelnosprawn\w*|visual impairment\w*|hearing loss)/i;

/** Someone your age could be meant, even when the page gives no age or school level. */
const YOUNG = /\b(?:teen\w*|youth|young (?:people|leaders?|changemakers?)|pupils?|high[\s-]schools?|secondary|under[\s-]?1[89]|mlodziez\w*|uczni\w*|licea\w*|summer (?:camp|school))\b/i;
const GIRLS = /\b(?:girls?'?s?|young women|women in|dziewcz\w*|kobiet\w*)\b/i;

/** The largest prize named, in rough dollars. */
export function prizeValue(text) {
  let best = 0;
  for (const match of String(text ?? '').matchAll(MONEY)) {
    const digits = (match[1] ?? match[3] ?? '').replace(/[ ,.](?=\d{3}\b)/g, '').replace(/[ ,]+$/, '').replace(',', '.');
    const amount = Number.parseFloat(digits) * (match[2] || match[4] ? 1000 : 1);
    const rate = RATE[Object.keys(RATE).find((unit) => match[0].toLowerCase().includes(unit))] ?? 1;
    if (Number.isFinite(amount)) best = Math.max(best, amount * rate);
  }
  return Math.round(best);
}

/**
 * @returns {{ main: boolean, points: number, why: string[] }}
 */
export function weighPost(item, match, profile, now = new Date()) {
  if (!profile?.interests?.length) return { main: true, points: 0, why: ['no interests set'] };
  const words = fold([item.title, item.tldr ?? item.summary, item.prize].filter(Boolean).join(' · '));
  const why = [];
  let points = 0;
  const add = (value, reason) => {
    points += value;
    why.push(`${value > 0 ? '+' : ''}${value} ${reason}`);
  };

  if (GIRLS.test(fold(item.title)) && !['female', 'nonbinary'].includes(profile.gender)) add(-9, 'for girls');

  // A guessed date most of a year away is the next round, which has not opened.
  if (isEstimatedDeadline(item) && daysUntil(item.deadline, now) > 180) add(-9, 'next round, date is a guess');

  // The AI read the page and found neither an age nor a school level: nearly always a degree or a researcher's grant.
  const readByAi = Boolean(item.tldr || item.aiReadAt);
  if (profile.educationLevel === 'high-school' && item.lane !== 'open' && readByAi && item.under18 !== 'yes' && match.checks?.level?.result === 'unknown' && match.checks?.age?.result === 'unknown' && !YOUNG.test(words)) add(-9, 'never mentions school students');

  const renown = item.renown ?? 0;
  if (renown >= 3) add(5, 'famous');
  else if (renown === 2) add(2, 'well known');
  const arts = ARTS.test(words);
  if (match.interests.length && !arts) add(match.interests.length > 1 ? 3 : 2, `about ${match.interests.slice(0, 2).join(', ')}`);
  if (arts) add(-3, 'arts or sport');
  if (LOCAL_SERVICE.test(words) || item.kind === 'volunteering') add(-3, 'volunteering');
  if (SPECIAL_GROUP.test(words)) add(-9, 'for a group you are not in');

  // The "fully funded" door is strict already, and those calls are meant for people from abroad.
  const funded = item.lane !== 'open';
  if (funded) add(3, 'fully funded');
  else if (item.fullyFunded || PAID_TRIP.test(words)) add(2, 'trip or costs paid');
  else if (['camp', 'summer-program', 'exchange', 'scholarship', 'school-abroad'].includes(item.kind)) add(1, 'a program, not a contest');
  const prize = prizeValue(`${item.prize ?? ''} ${item.tldr ?? ''}`);
  if (prize >= 5000) add(2, 'large prize');
  else if (prize >= 500) add(1, 'cash prize');

  const codes = profileCodes(profile);
  const home = match.facts?.geo?.restricted && (match.facts.geo.allowed ?? []).some((code) => codes.includes(code));
  if (home) add(1, 'for your country or region');
  // "Nationality not stated" on a page from another country usually means its own residents.
  else if (!funded && match.checks?.country?.result === 'unknown') add(-2, 'may be for locals only');

  return { main: points >= 3, points, why };
}

/** A catalog program is hand-checked, so only niche ones far from your interests step back. */
export function weighProgram(result, profile) {
  const { entry } = result;
  if (!profile?.interests?.length || entry.tier <= 2 || result.interests?.length) return { main: true, points: 0, why: [] };
  const words = fold(`${entry.name} ${entry.tldr ?? ''} ${(entry.fields ?? []).join(' ')}`);
  if (ARTS.test(words)) return { main: false, points: -3, why: ['arts or sport, niche'] };
  return { main: true, points: 0, why: [] };
}
