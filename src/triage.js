/**
 * Which posts deserve the AI's time tonight, and which were already judged.
 *
 * Every post is judged once. Posts that do not fit in tonight's AI budget wait
 * in a queue instead of being forgotten when they scroll off the feed.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from './config.js';
import { dateKey, fingerprint, fold, sha1, similarTitles } from './util.js';

export const JUDGED_FILE = join(paths.data, 'judged.json');
export const QUEUE_FILE = join(paths.data, 'queue.json');
/** Bump when the rules or the AI prompt change enough to look at old posts again. */
export const JUDGE_VERSION = 3;
const QUEUE_MAX = 4000;
const QUEUE_DAYS = 45;

/* Text is ASCII-folded first, so Polish words are written without accents. */
const SCHOOL =
  /\b(?:high[\s-]?school(?:ers?|s)?|secondary[\s-]school|sixth[\s-]?form|upper[\s-]secondary|school\s+students?|school\s+pupils?|teen(?:s|age|agers?)?|under[\s-]?(?:18|19|20)s?|pre[\s-]?college|pre[\s-]?university|k-?12|grades?\s+(?:9|10|11|12)|(?:ages?|aged)\s+(?:of\s+)?1[2-7]|1[2-7]\s*(?:-|–|to|and|do)\s*(?:1[6-9]|2\d)\b|olympiads?|youth|young\s+people|minors|uczni\w*|uczen\w*|licealist\w*|liceum|liceow|szkol\w*\s+(?:ponadpodstawow|srednich|srednie)\w*|mlodziez\w*|olimpiad\w*|nastolat\w*|maktab\w*|o.?quvchi\w*|schuler\w*|jugendlich\w*|lyceen\w*)/i;
const ADULT =
  /\b(?:ph\.?d|doctora\w*|post-?doc\w*|master'?s|msc|mba|bachelor'?s?|undergraduates?|graduates?|faculty|researchers?|professors?|professionals?|early[\s-]career|journalists?|entrepreneurs?\s+aged\s+(?:18|2\d)|nauczyciel\w*|doktorant\w*|studentow\s+studiow|naukowc\w*|samorzad\w*|przedsiebiorc\w*|ngo\s+staff)\b/i;
const OPPORTUNITY =
  /\b(?:appl(?:y|ications?)|deadline|register|registration|entries|competitions?|contests?|olympiads?|challenges?|hackathons?|scholarships?|fellowships?|grants?|awards?|prizes?|camps?|summer|winter\s+school|programs?|programmes?|exchange|internships?|academy|academies|residency|bootcamp|summit|conference|call\s+for|open\s+call|training|course|trainee\w*|volunteer|hack\w*|techathon|fully[\s-]funded|trip|travel|wyzwan\w*|rejestrac\w*|zawody|szkolen\w*|letni\w*\s+szkol\w*|szkol\w*\s+letni\w*|zawalcz|nagrod\w*|projekt\w*|wyjazd\w*|dofinansowan\w*|nabor\w*|rekrutac\w*|konkurs\w*|olimpiad\w*|stypendi\w*|oboz\w*|warsztat\w*|zgloszen\w*|wymian\w*|program\w*|staz\w*|akademi\w*|turniej\w*|hackaton\w*|tanlov\w*|musobaqa\w*|stipendiya\w*|wettbewerb\w*|bewerb\w*|ferienakademie|sommerschule|concours|bourse)/i;
/* Weaker signs of a call: enough to be read, after the posts that say so plainly. */
const INVITATION =
  /\b(?:wez\s+udzial|dolacz\w*|zaprasza\w*|spotkani\w*\s+dla|seminar\w*|wolontar\w*|join\b|be\s+part|become\b|call\b|recruit\w*|ambassador\w*|calling\b|mobility|volunteering|pitch|project|forum|mission|discovereu|talents?\b|creators\b|build\s+(?:a|an|your|anything)\b|design\s+(?:a|an|your)\b|ship\b|ysws|(?:game|website)\s*jams?|we.?ll\s+(?:take|send|give|fly|ship)\b)/i;
const CYRILLIC_INVITATION = /запрош|приглаш|участ|волонт/i;
/* \b does not work next to Cyrillic letters, and folding turns й into и and ї into і. */
const CYRILLIC_SCHOOL = /ученик|учениц|учащи|старших класс|школьни|школяр|старшекласс|старшоклас|подрост|підліт|оқушы|учні|учнів|(?:^|\D)1[2-7]\s*(?:-|–|—|до)\s*(?:1[6-9]|2\d)\s*(?:лет|рок)|(?:8|9|10|11)(?:\s*-?\s*(?:го|й|и))?\s*клас/i;
const CYRILLIC_OPPORTUNITY = /конкурс|олимпиад|олімпіад|стипенд|грант|програм|лагер|табір|табор|летн|літн|дедла|заявк|подать|подат|хакатон|стажир|стажув|обмен|обмін|байқау|турнир|турнір|саммит|саміт|форум|регистрац|реєстрац|чемпионат|чемпіонат|набор|набір|приз/i;
const CYRILLIC_ADULT = /магистр|магістр|бакалавр|аспирант|аспірант|докторант|phd|викладач|преподавател/i;
const CONTEST = /\b(?:competitions?|contests?|olympiads?|challenges?|hackathons?|essay|prizes?|konkurs\w*|olimpiad\w*|turniej\w*)/i;
const HERE = /\b(?:poland|polish|polsk\w*|warsaw|warszaw\w*|europe(?:an)?|eu\b|worldwide|international|all\s+(?:countries|nationalities)|global(?:ly)?|any\s+country)/i;
const ELSEWHERE =
  /\b(?:africans?|nigerians?|kenyans?|ghana(?:ian)?|indians?|pakistani?|bangladesh\w*|nepal\w*|filipino|indonesian?|developing\s+countries|u\.?s\.?\s+citizens?|canadian\s+citizens?)\b/i;

/* Lists with a "Who can apply" line say plainly when a program is for one country's residents. */
const WHO = /\bwho(?:\s+can\s+apply)?:\s*(.{10,600}?)(?=\s(?:·\s|where:|link:|deadline:)|$)/i;
const PLACES =
  'u\\.?s\\.?a?|united\\s+states|american|canad(?:a|ian)|ontario|alberta|quebec|british\\s+columbia|brazil(?:ian)?|argentin\\w+|colombia\\w*|mexic\\w+|chile\\w*|peru\\w*|south\\s+africa\\w*|african|nigeria\\w*|kenya\\w*|ghana\\w*|india\\w*|pakistan\\w*|bangladesh\\w*|nepal\\w*|philippin\\w+|filipino|indonesia\\w*|singapore\\w*|malaysia\\w*|australia\\w*|new\\s+zealand\\w*|hong\\s+kong|japan\\w*|korea\\w*|china|chinese|uk|united\\s+kingdom|scotland|england|wales|ireland|irish|kazakh\\w*|uzbek\\w*|kyrgyz\\w*|russia\\w*';
const LOCAL_ONLY = new RegExp(`\\b(?:${PLACES})\\s+(?:citizens?|nationals?|residents?|(?:(?:high|secondary|state)[\\s-]?)?schools?|students?|pupils?|youth|teens?)\\b|\\b(?:citizens?|nationals?|residents?|resident|living|enrolled|schools?|students?|studying|youth|teens?)\\b[^.;]{0,40}\\b(?:in|of|from|across)\\s+(?:the\\s+)?(?:greater\\s+)?(?:${PLACES})\\b|permanent\\s+residents?\\b|\\bcounty|\\bcounties`, 'i');
const ANYONE = /\b(?:worldwide|international(?:ly)?|any\s+(?:country|nationality|nation)|all\s+(?:countries|nationalities)|global(?:ly)?|anywhere|world|europe(?:an)?|eu|poland|polish|abroad|non-?u\.?s|overseas|outside\s+the)\b/i;
/* The "Where:" part of a row can open it to everyone: "Open worldwide · open to international students". */
const WHERE_OPEN = /\bwhere:[^\n]{0,200}?\b(?:worldwide|international\s+(?:students|applicants)|any\s+country|all\s+(?:countries|nationalities))\b/i;
const YOUNG_ONLY = /\b(?:klas(?:y|a)?\s+(?:[1-7]|i|ii|iii|iv|v|vi|vii)\s*(?:-|–|do)\s*(?:[2-8]|ii|iii|iv|v|vi|vii|viii)\b|przedszkol\w*|(?:uczni\w*|dla)\s+(?:klas\s+)?szkol\s+podstawowych|roczniko?w?\s+201[2-9]|elementary\s+school|primary\s+school)/i;
const FOR_LICEUM = /ponadpodstawow|sredni|lice(?:um|a|ow|al)|\bLO\b|technik|high[\s-]?school|secondary/i;
const OLD_NEWS = /^(?:wyniki|laureaci|zakonczy|podsumowa|gala\b|results?\b|winners?\b|meet\s+the\s+winners|znamy\s+(?:laureat|zwyciezc|wynik)|relacja|komunikat\s+po)/i;
const STALE_DAYS = 90;

/** Score a post for this reader; below 0 is not worth an AI call. */
export function triage(item, source = {}, { now = new Date() } = {}) {
  const title = fold(item.title ?? '');
  const text = fold(`${item.title ?? ''} ${item.summary ?? ''} ${String(item.pageText ?? '').slice(0, 3000)}`);
  const forSchool = (value) => SCHOOL.test(value) || CYRILLIC_SCHOOL.test(value);
  const forAdults = (value) => ADULT.test(value) || CYRILLIC_ADULT.test(value);
  // Every row of a catalogue is an opportunity, even when its name does not say so.
  const named = source.catalogue || OPPORTUNITY.test(text) || CYRILLIC_OPPORTUNITY.test(text);
  // Skipped for good only when nothing in the text itself points at a call or at school students.
  // A sitemap gives only a name, too little to rule anything out.
  if (!named && source.type !== 'sitemap' && !forSchool(text) && !INVITATION.test(text) && !CYRILLIC_INVITATION.test(text)) return { score: -10, school: false, reason: 'not an opportunity' };
  const school = forSchool(text) || source.audience === 'high-school';
  const adult = forAdults(text);
  let score = 0;
  if (source.audience === 'high-school') score += 4;
  if (forSchool(title)) score += 4;
  else if (forSchool(text)) score += 3;
  if (CONTEST.test(title)) score += 1;
  if (HERE.test(text)) score += 1;
  if (forAdults(title)) score -= 4;
  else if (adult && !school) score -= 3;
  if (ELSEWHERE.test(title)) score -= 3;
  if (/\bfully[\s-]funded\b/i.test(text)) score += 1;
  const who = WHO.exec(text)?.[1] ?? '';
  if (who && LOCAL_ONLY.test(who) && !ANYONE.test(who) && !WHERE_OPEN.test(text) && !/\binternational\b/i.test(title)) return { score: -6, school, reason: 'for other countries' };
  if (YOUNG_ONLY.test(title) && !FOR_LICEUM.test(title)) return { score: -5, school, reason: 'for younger pupils' };
  if (OLD_NEWS.test(title.trim())) return { score: -4, school, reason: 'results, not a call' };
  const age = item.publishedAt ? (now.getTime() - Date.parse(item.publishedAt)) / 86_400_000 : 0;
  if (age > STALE_DAYS && !item.edition) return { score: -3, school, reason: 'old post' };
  // Without a word like "apply": read it after the clear ones.
  if (!named) score = Math.min(score, 0);
  return { score, school, reason: score < 0 ? (adult ? 'for adults or university' : 'for other countries') : null };
}

/* ------------------------------------------------------------------------ */
/* Memory                                                                   */
/* ------------------------------------------------------------------------ */

function readJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  mkdirSync(paths.data, { recursive: true });
  const temp = `${file}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  renameSync(temp, file);
}

/** A post is the same post while its address, headline and (for lists) date stay the same: "Apply for 2028" is new. */
export function judgeKey(item) {
  return sha1(`${item.id}|${fingerprint(item.title)}${item.edition ? `|${item.edition}` : ''}`).slice(0, 12);
}

export function loadJudged(file = JUDGED_FILE) {
  const data = readJson(file, {});
  if (!data.items) return {};
  if (data.version === JUDGE_VERSION) return data.items;
  // Version 2 skipped, grouped and ruled out too much. What the AI itself read stays read.
  return data.version === 2 ? Object.fromEntries(Object.entries(data.items).filter(([, [, verdict]]) => verdict === 'ai')) : {};
}

export function saveJudged(items, now = new Date(), file = JUDGED_FILE) {
  const oldest = dateKey(new Date(now.getTime() - 240 * 86_400_000));
  const kept = Object.fromEntries(Object.entries(items).filter(([, [day]]) => day >= oldest));
  writeJson(file, { version: JUDGE_VERSION, items: kept });
}

export function markJudged(judged, items, verdict, now = new Date()) {
  for (const item of items) judged[judgeKey(item)] = [dateKey(now), verdict];
  return judged;
}

export function loadQueue(file = QUEUE_FILE) {
  const data = readJson(file, {});
  return Array.isArray(data.items) ? data.items : [];
}

/** Keep the best waiting posts; returns how many had to be let go. */
export function saveQueue(items, now = new Date(), file = QUEUE_FILE) {
  const oldest = dateKey(new Date(now.getTime() - QUEUE_DAYS * 86_400_000));
  const today = dateKey(now);
  const alive = items
    .map((item) => ({ ...item, pageText: undefined, queuedOn: item.queuedOn ?? today }))
    .filter((item) => item.queuedOn >= oldest)
    .sort((a, b) => Number(a.triage?.doubtful ?? false) - Number(b.triage?.doubtful ?? false) || (b.triage?.score ?? 0) - (a.triage?.score ?? 0) || String(b.queuedOn).localeCompare(a.queuedOn));
  writeJson(file, { version: 1, items: alive.slice(0, QUEUE_MAX) });
  return Math.max(0, alive.length - QUEUE_MAX) + (items.length - alive.length);
}

/** Several sites post the same call the same week: judge it once. */
export function groupReposts(items) {
  const leaders = [];
  const reposts = [];
  for (const item of items) {
    if (leaders.some((leader) => similarTitles(leader.title, item.title))) reposts.push(item);
    else leaders.push(item);
  }
  return { leaders, reposts };
}
