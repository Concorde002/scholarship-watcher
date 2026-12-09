import test from 'node:test';
import assert from 'node:assert/strict';
import { checkGeo, extractGeo, inRegion, normalizePlaces } from '../src/geo.js';

const POLE = ['PL'];
const verdict = (text) => checkGeo(extractGeo(text), POLE).result;

test('demonym audiences restrict to that country', () => {
  const geo = extractGeo('Applications are open for young Nigerian students aged 16-25.');
  assert.equal(geo.restricted, true);
  assert.deepEqual(geo.allowed, ['NG']);
  assert.equal(checkGeo(geo, POLE).text, 'Only for Nigeria');
});

test('residence rules ("must live in Canada") restrict', () => {
  const geo = extractGeo('You must live in Canada to apply. Ages 16-17.');
  assert.deepEqual(geo.allowed, ['CA']);
  assert.equal(verdict('You must live in Canada to apply.'), 'fail');
  assert.equal(verdict('This is for you if you live in Canada.'), 'fail');
});

test('feed boilerplate is not read as an audience', () => {
  const text = 'Merck fellowship for PhD students. The post Merck Fellowship appeared first on Opportunities For Africans.';
  assert.equal(extractGeo(text).restricted, null);
});

test('open-to-all phrasing passes', () => {
  assert.equal(verdict('Open to students from all countries.'), 'pass');
  assert.equal(verdict('Applicants of all nationalities are welcome.'), 'pass');
  assert.equal(verdict('Young people from all over the world can apply.'), 'pass');
});

test('"all countries except" excludes only the listed countries', () => {
  const geo = extractGeo('Open to all countries except the United States.');
  assert.deepEqual(geo.except, ['US']);
  assert.equal(checkGeo(geo, POLE).result, 'pass');
  assert.equal(checkGeo(geo, ['US']).result, 'fail');
});

test('EU and EU/EEA audiences include Poland', () => {
  assert.equal(verdict('Open to citizens of EU member states.'), 'pass');
  assert.equal(verdict('Applicants must be EU/EEA citizens.'), 'pass');
  assert.equal(verdict('For residents of the European Union.'), 'pass');
});

test('developing-country programs exclude Poland', () => {
  assert.equal(verdict('For students from developing countries.'), 'fail');
  assert.equal(inRegion('NG', 'DEVELOPING'), true);
  assert.equal(inRegion('PL', 'DEVELOPING'), false);
});

test('a host location is not an audience', () => {
  assert.equal(extractGeo('The program is hosted at leading European universities.').restricted, null);
});

test('silence means unknown, not open', () => {
  assert.equal(verdict('Apply now for this great fully funded summer school.'), 'unknown');
});

test('normalizePlaces maps names, regions and "any"', () => {
  assert.deepEqual(normalizePlaces(['Poland', 'EU']), ['PL', 'EU']);
  assert.deepEqual(normalizePlaces('worldwide'), ['ANY']);
  assert.deepEqual(normalizePlaces(['UK']), ['GB']);
  assert.equal(normalizePlaces(null), null);
});
