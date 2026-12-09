import test from 'node:test';
import assert from 'node:assert/strict';
import { detectDelivery, detectLevels, extractAgeBounds, extractAgePolicy, extractAgeRange } from '../src/eligibility.js';
import { matchItem } from '../src/match.js';
import { ageOn, classOffset, describeOffset, normalizeProfile } from '../src/profile.js';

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
});

const item = (title, summary, extra = {}) => ({ id: title, title, summary, deadline: '2027-01-20', url: 'https://example.org', ...extra });

test('profile accepts DD.MM.YYYY and computes age on a date', () => {
  assert.equal(normalizeProfile({ birthDate: '12.04.2010', citizenship: ['PL'] }).birthDate, '2010-04-12');
  assert.equal(ageOn(PROFILE, new Date('2027-04-11')), 16);
  assert.equal(ageOn(PROFILE, new Date('2027-04-12')), 17);
  assert.throws(() => normalizeProfile({ birthDate: '2010-04-12' }), /citizenship/);
});

test('class offset follows US terms', () => {
  assert.equal(classOffset(PROFILE, 2027), 2);
  assert.equal(describeOffset(2), 'rising junior');
  assert.equal(describeOffset(1), 'rising senior');
});

test('event dates are not age ranges ("14–20 August")', () => {
  const text = 'The summit runs 14–20 August 2027 in Vancouver.';
  assert.equal(extractAgeRange(text), null);
  assert.deepEqual(extractAgeBounds(text), { min: null, max: null, evidence: null });
  assert.equal(extractAgePolicy('Held 14-20 June 2027 for PhD and MBA students.').minAge, null);
});

test('one-sided age limits', () => {
  assert.equal(extractAgeBounds('Open to young leaders under 30.').max, 29);
  assert.equal(extractAgeBounds('Applicants must be at least 16 years old.').min, 16);
  assert.equal(extractAgeBounds('Participants 18+ only.').min, 18);
  assert.equal(extractAgePolicy('Students aged 15-18 can apply.').maxAge, 18);
});

test('detectDelivery separates online, in-person and hybrid', () => {
  assert.equal(detectDelivery('A free virtual program held on Zoom.').format, 'online');
  assert.equal(detectDelivery('A two-week residential camp on campus in Oxford.').format, 'in-person');
  assert.equal(detectDelivery('Hybrid format: online sessions and an in-person final in Berlin.').format, 'hybrid');
  assert.equal(detectDelivery('Apply now for this great scholarship.').format, 'unknown');
});

test('detectLevels trusts the title and reads school levels', () => {
  assert.deepEqual(detectLevels({ title: 'Merck Fellowship for PhD students' }).levels, ['phd']);
  assert.deepEqual(detectLevels({ title: 'Summer program', text: 'Open to high school students in grades 10-11.' }).levels, ['high-school']);
  assert.deepEqual(detectLevels({ title: 'Scholarship', text: 'Open to high school graduates entering university.' }).levels, ['undergraduate']);
  assert.ok(!detectLevels({ title: 'Scholarship', text: 'For medical school students.' }).levels.includes('high-school'));
});

test('residence-restricted summit is ineligible (Rick Hansen case)', () => {
  const result = matchItem(
    item('Youth Leadership Summit 2027 in Canada', 'Fully funded summit for youth aged 16-17. You must live in Canada to apply. Runs 14–20 August 2027.'),
    PROFILE,
    { now: NOW },
  );
  assert.equal(result.verdict, 'ineligible');
  assert.equal(result.blockers[0].key, 'country');
});

test('PhD fellowship is ineligible on level, not age (Merck case)', () => {
  const result = matchItem(item('Merck Fellowship 2027 for PhD students', 'Fully funded. Open to PhD and MBA students. Runs 14–20 June 2027.'), PROFILE, { now: NOW });
  assert.equal(result.verdict, 'ineligible');
  assert.ok(result.blockers.some((blocker) => blocker.key === 'level'));
  assert.ok(!result.blockers.some((blocker) => blocker.key === 'age'));
});

test('nationality-restricted scholarship is ineligible (NLNG case)', () => {
  const result = matchItem(item('NLNG Undergraduate Scholarship 2027', 'For young Nigerian students in their first year of university.'), PROFILE, { now: NOW });
  assert.equal(result.verdict, 'ineligible');
  assert.ok(result.blockers.some((blocker) => blocker.key === 'country'));
});

test('online-only programs are dropped for an in-person profile', () => {
  const result = matchItem(item('Your Big Year 2027', 'A free online competition for students aged 15-30, held virtually.'), PROFILE, { now: NOW });
  assert.equal(result.verdict, 'ineligible');
  assert.equal(result.blockers[0].key, 'online');
});

test('a fitting in-person program is eligible with reasons', () => {
  const result = matchItem(
    item(
      'Fully Funded Physics Summer School in Germany 2027',
      'A fully funded residential summer school in Heidelberg for high school students aged 15-18 from all countries. July 2027.',
    ),
    PROFILE,
    { now: NOW },
  );
  assert.equal(result.verdict, 'eligible');
  assert.deepEqual(result.blockers, []);
  assert.ok(result.interests.length > 0);
});

test('too young for the program start fails the age check', () => {
  const result = matchItem(item('Leadership Forum 2027', 'Fully funded in-person forum in Vienna for students aged 18-24 from all countries. June 2027.'), PROFILE, { now: NOW });
  assert.equal(result.verdict, 'ineligible');
  assert.equal(result.blockers[0].key, 'age');
});
