import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateProgram, findProgram, futureDeadlines, loadCatalog, normalizeEntry } from '../src/catalog.js';
import { normalizeProfile } from '../src/profile.js';

const NOW = new Date('2026-12-08T12:00:00');
const PROFILE = normalizeProfile({
  birthDate: '2010-04-12',
  citizenship: ['PL'],
  residence: 'PL',
  classOf: 2029,
  educationLevel: 'high-school',
  interests: ['physics', 'ai'],
  formats: ['in-person', 'hybrid'],
  fees: 'aid-covers-full',
  paidMinTier: 2,
  skip: ['emergent-ventures'],
});

const programs = loadCatalog();
const byId = (id) => {
  const entry = programs.find((program) => program.id === id);
  assert.ok(entry, `catalog entry ${id} exists`);
  return entry;
};

test('shipped catalog loads with unique ids', () => {
  assert.ok(programs.length >= 50);
  assert.equal(new Set(programs.map((program) => program.id)).size, programs.length);
});

test('YYGS is eligible for a 16-year-old rising junior with aid', () => {
  const result = evaluateProgram(byId('yygs'), PROFILE, { now: NOW });
  assert.equal(result.verdict, 'eligible');
  assert.equal(result.year, 2027);
});

test('RSI and SSP come back as "later" (too young this cycle)', () => {
  for (const id of ['rsi-mit', 'ssp']) {
    const result = evaluateProgram(byId(id), PROFILE, { now: NOW });
    assert.equal(result.verdict, 'later', id);
    assert.equal(result.year, 2028, id);
  }
});

test('UWC is ineligible when the next intake is past the age limit', () => {
  // Its own entry: the shipped one now has a birth-date window that changes each round.
  const school = normalizeEntry({ id: 'school', name: 'Two-year school', url: 'https://example.org', tier: 1, confidence: 0.9, eligibility: { minAge: 15, maxAge: 16 }, cycle: { programDates: 'Starts August 2027' } });
  const result = evaluateProgram(school, PROFILE, { now: NOW });
  assert.equal(result.verdict, 'ineligible');
  assert.equal(result.blockers[0].key, 'age');
});

test('US-only and paid non-selective programs are ineligible', () => {
  assert.ok(evaluateProgram(byId('bezos-scholars'), PROFILE, { now: NOW }).blockers.some((blocker) => blocker.key === 'country'));
  assert.equal(evaluateProgram(byId('immerse-education'), PROFILE, { now: NOW }).blockers[0].key, 'funding');
});

test('programs on the skip list are skipped', () => {
  assert.equal(evaluateProgram(byId('emergent-ventures'), PROFILE, { now: NOW }).verdict, 'skip');
});

test('futureDeadlines ignores accept-offer and tuition dates', () => {
  const text = 'Applications close January 6, 2027. Admitted students must accept their offer and pay tuition by December 16, 2026.';
  assert.deepEqual(futureDeadlines(text, NOW), ['2027-01-06']);
});

test('findProgram links aggregator posts to catalog entries', () => {
  assert.equal(findProgram('Yale Young Global Scholars 2027 now open', programs)?.id, 'yygs');
  assert.equal(findProgram('Random Leadership Summit 2027', programs), null);
});

test('normalizeEntry fills safe defaults', () => {
  const entry = normalizeEntry({ id: 'x', name: 'X Program', url: 'https://example.org' });
  assert.equal(entry.id, 'x');
  assert.ok(Array.isArray(entry.aliases));
});

test('a grade rule in words lets a school student through', () => {
  const entry = (gradeRule) => normalizeEntry({ id: 'x', name: 'Contest', kind: 'olympiad', url: 'https://x.org', tier: 2, format: 'in-person', eligibility: { citizenship: 'any', residence: ['PL'], gradeRule }, cost: { model: 'free' }, cycle: { deadlineMonth: 3 } });
  const level = (rule) => evaluateProgram(entry(rule), PROFILE, { now: NOW }).verdict;
  for (const rule of ['Students of upper-secondary and primary schools', 'School pupils', 'Pupils of the Polish school system', 'Secondary school and university students', 'Up to the final school year; not yet a university student', 'Grades 9-12']) assert.equal(level(rule), 'eligible', rule);
  assert.notEqual(level('Undergraduates only'), 'eligible');
});
