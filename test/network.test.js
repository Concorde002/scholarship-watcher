import test from 'node:test';
import assert from 'node:assert/strict';
import { neverConnected, waitForNetwork } from '../src/network.js';
import { sourceHealth } from '../src/source-health.js';

const fakeTime = () => {
  let now = 0;
  return { clock: () => now, wait: async (ms) => { now += ms; } };
};

test('waits for the connection and carries on when it returns', async () => {
  let calls = 0;
  let told = 0;
  const result = await waitForNetwork(['a', 'b'], { ...fakeTime(), onWait: () => (told += 1), resolve: async () => { calls += 1; if (calls <= 8) throw new Error('ENOTFOUND'); return {}; } });
  assert.equal(result.online, true);
  assert.equal(result.waitedMs, 4 * 30_000);
  assert.equal(told, 1);
});

test('gives up before the next hourly run', async () => {
  const result = await waitForNetwork(['a'], { ...fakeTime(), resolve: async () => { throw new Error('ENOTFOUND'); } });
  assert.equal(result.online, false);
  assert.ok(result.waitedMs <= 50 * 60_000);
});

test('only errors from before the connection are retried, so nobody gets two emails', () => {
  assert.ok(neverConnected('getaddrinfo ENOTFOUND smtp.gmail.com'));
  assert.ok(!neverConnected('Greeting never received'));
  assert.ok(!neverConnected('Invalid login: 535'));
});

test('being offline does not mark every source as broken', () => {
  const results = [{ source: { id: 'x', name: 'X' }, items: [], error: 'fetch failed' }];
  assert.deepEqual(sourceHealth(results, { save: false, file: '/nonexistent.json' }).silent, []);
});
