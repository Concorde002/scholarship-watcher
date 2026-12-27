import test from 'node:test';
import assert from 'node:assert/strict';
import { checkGeo, extractGeo, geoFromSummary, inRegion, normalizePlaces } from '../src/geo.js';
import { mergeVerdict } from '../src/analyze.js';
import { dropRejected } from '../src/store.js';
import { evaluateCatalog, normalizeEntry } from '../src/catalog.js';
import { preparePersonalDigest } from '../src/personal-digest.js';
import { normalizeProfile } from '../src/profile.js';

const allowed = (text) => extractGeo(text).allowed.sort();

test('U.S. and UK citizenship rules are recognised however they are written', () => {
  for (const text of ['Who can apply: U.S. citizens aged 15 to 18.5', 'US citizens only', 'Must be U.S. citizens or permanent residents', 'American citizens in grades 9-12']) assert.deepEqual(allowed(text), ['US'], text);
  assert.deepEqual(allowed('For UK residents aged 14 to 18'), ['GB']);
  for (const text of ['Open to US citizens and international students', 'Aid for non-U.S. citizens is available', 'Join us and residents of the camp']) assert.notDeepEqual(allowed(text), ['US'], text);
});

test('every country counts, not only the common ones', () => {
  assert.deepEqual(allowed('Who can apply: Jamaican nationals aged 15 to 29, living in Jamaica'), ['JM']);
  assert.deepEqual(allowed('citizens of Kazakhstan, Kyrgyzstan or Mongolia'), ['KG', 'KZ', 'MN']);
  assert.deepEqual(normalizePlaces(['Jamaica', 'California', 'Kosovo']), ['JM', 'US', 'XK']);
  assert.equal(checkGeo(extractGeo('For Zambian and for Malian students'), ['PL']).result, 'fail');
  assert.equal(checkGeo({ restricted: true, allowed: normalizePlaces(['Africa']) }, ['ML']).result, 'pass');
});

test('a place nobody can place is unclear, never "open to everyone"', () => {
  const item = { id: 'a', title: 'Local contest', summary: '' };
  const verdict = { id: 'a', fullyFunded: false, applicationFee: false, freeToEnter: true, kind: 'competition', highSchool: true, confidence: 0.8 };
  assert.equal(mergeVerdict(item, { ...verdict, eligibleCountries: ['Lower Silesia'] }).geo.restricted, null);
  assert.equal(mergeVerdict(item, { ...verdict, eligibleCountries: ['Jamaica'] }).geo.restricted, true);
  assert.equal(mergeVerdict(item, { ...verdict, eligibleCountries: ['any'] }).geo.restricted, false);
});

test('an AI "no" takes back what the keywords let through', () => {
  const store = { items: { a: { id: 'a' }, b: { id: 'b' } } };
  assert.equal(dropRejected(store, [{ id: 'a', status: 'rejected', verifiedBy: 'opencode', reason: 'MBA' }, { id: 'b', status: 'rejected', verifiedBy: 'heuristic' }, { id: 'c', status: 'rejected', verifiedBy: 'opencode' }]), 1);
  assert.equal(store.items.a.dropped, 'MBA');
  assert.equal(store.items.b.dropped, undefined);
});

test('a saved post about a program that joined the catalog later is shown once', () => {
  const profile = normalizeProfile({ birthDate: '2009-08-20', citizenship: ['PL'], residence: 'PL', classOf: 2028 });
  const now = new Date('2026-12-27T10:00:00');
  const programs = [normalizeEntry({ id: 'camp-x', name: 'Northern Lights Rocket Camp', kind: 'camp', tier: 2, confidence: 0.9, format: 'in-person', cost: { model: 'free' }, eligibility: { gradeRule: 'High school', citizenship: 'any', residence: 'any' }, cycle: { opensOn: '2026-12-01', opensConfirmed: true, deadline: '2027-02-01', deadlineConfirmed: true } })];
  const post = { id: 'p1', title: 'Northern Lights Rocket Camp 2027', url: 'https://example.org/p', deadline: '2027-02-01', lane: 'open', kind: 'camp', fullyFunded: true, format: 'in-person', levels: ['high-school'], geo: { restricted: false, allowed: ['ANY'], except: [] }, firstSeen: '2026-12-20' };
  const digest = preparePersonalDigest({ now, profile, accepted: [post], catalog: evaluateCatalog(programs, profile, { now }), links: false });
  assert.equal(digest.counts.list, 1);
});

test('a remark about U.S. or UK people is not a limit on who may apply', () => {
  for (const text of [
    'Open to students from all countries. US citizens must also send form W-9.',
    'Visa information: UK nationals do not need a visa.',
    'Fees: US residents pay 50 dollars; everyone may apply.',
    'Scholarships for US citizens and Polish citizens.',
  ]) assert.notEqual(extractGeo(text).restricted, true, text);
  assert.deepEqual(allowed('Applicants must be US citizens or permanent residents.'), ['US']);
});

test('GEO-SUMMARY: the one-line summary says whose students it is for, and only that', () => {
  const read = (text) => geoFromSummary(text)?.allowed ?? null;
  assert.deepEqual(read('Free essay contest for US 11th and 12th graders on the Constitution.'), ['US']);
  assert.deepEqual(read('Free science program for Caribbean high school students, mostly virtual.'), ['CARIBBEAN']);
  assert.deepEqual(read('Free video contest for U.S. high school students showing their science.'), ['US']);
  assert.deepEqual(read('Free poetry translation competition for UK and Irish under-18s.').sort(), ['GB', 'IE']);
  assert.deepEqual(read('Free national chemistry olympiad for Dutch havo and vwo pupils.'), ['NL']);
  assert.deepEqual(read('Coding bootcamp for African girls.'), ['AFRICA']);
  assert.deepEqual(read('History contest for Polish schoolchildren on the złoty.'), ['PL']);
  // Where you go is not who may apply. Reading these as limits would hide the best ones.
  for (const text of [
    'Full scholarship to US high schools for students aged 15-17.',
    'Scholarship for US high schools, open to students worldwide.',
    'Trip to the European Parliament for students.',
    'Free visit to Polish companies for students.',
    'Free course for high school students at American universities.',
    'Funded year for American exchange students and hosts.',
    'Programme for young people with American mentors.',
    'Contest for US and international high school students.',
    'Free essay competition for high school students worldwide.',
    '',
    null,
  ]) assert.equal(read(text), null, String(text));
});

test('GEO-REGIONS: regions the AI names are known, so they limit instead of being ignored', () => {
  assert.deepEqual(normalizePlaces(['English-speaking Caribbean']), ['CARIBBEAN']);
  assert.deepEqual(normalizePlaces(['North America']), ['NORTH_AMERICA']);
  assert.deepEqual(normalizePlaces(['Commonwealth']), ['COMMONWEALTH']);
  assert.equal(inRegion('PL', 'CARIBBEAN'), false);
  assert.deepEqual(extractGeo('Who can apply: Citizens or permanent residents of the English-speaking Caribbean or Bermuda').allowed, ['CARIBBEAN']);
});

test('GEO-ESA: ESA states include Poland, and a list that says "and others" rules nobody out', () => {
  const pass = (list) => { const places = normalizePlaces(list); return places === null ? 'open-ended' : checkGeo({ restricted: true, allowed: places, except: [] }, ['PL']).result; };
  assert.equal(pass(['ESA member and associate states', 'Canada']), 'pass');
  assert.equal(pass(['United Kingdom', 'Ireland', '20+ countries via international rounds']), 'open-ended');
  assert.equal(pass(['United Kingdom', 'Ireland']), 'fail');
  assert.equal(pass(['Kazakhstan', 'Baltic countries']), 'fail');
  assert.equal(checkGeo({ restricted: true, allowed: normalizePlaces(['Baltic states']), except: [] }, ['LT']).result, 'pass');
});
