import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from './config.js';

/**
 * The person the digest is for. Lives in config/profile.json, which is
 * gitignored: it holds a birth date and nationality, and the repo is public.
 * Without a profile the watcher falls back to the generic fully-funded digest.
 */

export const PROFILE_FILE = process.env.PROFILE_FILE || join(paths.root, 'config', 'profile.json');

const DEFAULTS = {
  citizenship: [],
  residence: null,
  classOf: null,
  educationLevel: 'high-school',
  interests: [],
  formats: ['in-person', 'hybrid'],
  fees: 'aid-covers-full',
  paidMinTier: 2,
  maxUnclear: 5,
};

function parseBirthDate(value) {
  const text = String(value ?? '').trim();
  let match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) return `${match[1]}-${match[2]}-${match[3]}`;
  match = text.match(/^(\d{4})-(\d{2})$/);
  if (match) return `${match[1]}-${match[2]}-15`;
  match = text.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/);
  if (match) return `${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}`;
  return null;
}

/** Validate and fill defaults. Throws on a profile that cannot be used. */
export function normalizeProfile(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('profile must be a JSON object');
  const birthDate = parseBirthDate(raw.birthDate);
  if (!birthDate) throw new Error('profile.birthDate must be YYYY-MM-DD');
  const citizenship = (Array.isArray(raw.citizenship) ? raw.citizenship : [raw.citizenship])
    .filter(Boolean)
    .map((code) => String(code).toUpperCase());
  if (!citizenship.length) throw new Error('profile.citizenship needs at least one ISO country code, e.g. ["PL"]');
  const residence = String(raw.residence ?? citizenship[0]).toUpperCase();
  const fees = ['fully-funded', 'aid-covers-full', 'any'].includes(raw.fees) ? raw.fees : DEFAULTS.fees;

  return {
    ...DEFAULTS,
    ...raw,
    birthDate,
    citizenship,
    residence,
    classOf: Number.isInteger(raw.classOf) ? raw.classOf : null,
    interests: Array.isArray(raw.interests) ? raw.interests.map(String) : [],
    formats: Array.isArray(raw.formats) && raw.formats.length ? raw.formats : DEFAULTS.formats,
    fees,
    paidMinTier: Number.isInteger(raw.paidMinTier) ? raw.paidMinTier : DEFAULTS.paidMinTier,
  };
}

export function loadProfile(file = PROFILE_FILE) {
  if (!existsSync(file)) return null;
  return normalizeProfile(JSON.parse(readFileSync(file, 'utf8')));
}

/** Whole years old on an ISO date (or Date). */
export function ageOn(profile, when) {
  const [by, bm, bd] = profile.birthDate.split('-').map(Number);
  const date = when instanceof Date ? when : new Date(`${String(when).slice(0, 10)}T12:00:00`);
  if (Number.isNaN(date.getTime())) return null;
  let age = date.getFullYear() - by;
  const beforeBirthday = date.getMonth() + 1 < bm || (date.getMonth() + 1 === bm && date.getDate() < bd);
  if (beforeBirthday) age -= 1;
  return age;
}

/** Citizenship + residence codes, deduplicated. */
export function profileCodes(profile) {
  return [...new Set([...(profile.citizenship ?? []), profile.residence].filter(Boolean))];
}

/** "class of 2029" → in summer 2027 the person is a rising junior (offset 2). */
export function classOffset(profile, programYear) {
  if (!profile.classOf || !programYear) return null;
  return profile.classOf - programYear;
}

const OFFSET_NAMES = {
  0: 'graduating senior',
  1: 'rising senior',
  2: 'rising junior',
  3: 'rising sophomore',
  4: 'rising freshman',
};

export function describeOffset(offset) {
  return OFFSET_NAMES[offset] ?? (offset < 0 ? 'school leaver' : `${offset} years before graduation`);
}

/** Interest keywords → regexes. Unknown interests are matched literally. */
const INTEREST_PATTERNS = {
  'computer science': /\b(computer\s+science|computing|coding|programming|software|hackathons?|developers?|informatics|cs)\b/i,
  cs: /\b(computer\s+science|computing|coding|programming|software|hackathons?|informatics)\b/i,
  ai: /\b(artificial\s+intelligence|machine\s+learning|\bai\b|deep\s+learning|data\s+science|llms?)\b/i,
  'artificial intelligence': /\b(artificial\s+intelligence|machine\s+learning|\bai\b|deep\s+learning|data\s+science)\b/i,
  physics: /\b(physics|astrophysics|astronomy|quantum|particle|cern|space\s+science)\b/i,
  math: /\b(math(?:s|ematics|ematical)?|olympiad|number\s+theory|combinatorics)\b/i,
  mathematics: /\b(math(?:s|ematics|ematical)?|olympiad|number\s+theory|combinatorics)\b/i,
  entrepreneurship: /\b(entrepreneur(?:s|ship|ial)?|start[\s-]?ups?|founders?|ventures?|innovation|business|econom(?:ics|y|ic)|finance)\b/i,
  leadership: /\b(leadership|leaders?|changemakers?|youth\s+assembly)\b/i,
  debate: /\b(debat(?:e|ing)|model\s+united\s+nations|\bmun\b|parliament|diplomacy|public\s+speaking)\b/i,
  research: /\b(research|laborator(?:y|ies)|scientists?|stem)\b/i,
  science: /\b(science|stem|research|laborator(?:y|ies))\b/i,
  policy: /\b(policy|governance|diplomacy|international\s+relations|public\s+affairs)\b/i,
};

export function interestMatches(profile, text) {
  const hits = [];
  for (const interest of profile?.interests ?? []) {
    const key = interest.toLowerCase();
    const re =
      INTEREST_PATTERNS[key] ??
      new RegExp(`\\b${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    if (re.test(text)) hits.push(interest);
  }
  return hits;
}
