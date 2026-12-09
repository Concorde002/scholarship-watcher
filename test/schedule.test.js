import test from 'node:test';
import assert from 'node:assert/strict';
import { lastSlot, nextRunAt, runDue } from '../src/schedule.js';

const at = (y, mo, d, h, mi = 0) => new Date(y, mo - 1, d, h, mi, 0, 0);

test('lastSlot is today after the run time and yesterday before it', () => {
  assert.deepEqual(lastSlot('22:00', at(2026, 12, 9, 23, 5)), at(2026, 12, 9, 22));
  assert.deepEqual(lastSlot('22:00', at(2026, 12, 9, 22, 0)), at(2026, 12, 9, 22));
  assert.deepEqual(lastSlot('22:00', at(2026, 12, 9, 9, 30)), at(2026, 12, 8, 22));
  assert.deepEqual(lastSlot('22:00', at(2026, 1, 1, 8)), at(2025, 12, 31, 22));
});

test('the hourly check skips once the digest went out after the run time', () => {
  const sent = at(2026, 12, 9, 22, 1);
  assert.equal(runDue({ time: '22:00', lastSentAt: sent, now: at(2026, 12, 9, 23) }).due, false);
  assert.equal(runDue({ time: '22:00', lastSentAt: sent, now: at(2026, 12, 10, 9) }).due, false);
  assert.equal(runDue({ time: '22:00', lastSentAt: sent, now: at(2026, 12, 10, 21, 59) }).due, false);
  assert.equal(runDue({ time: '22:00', lastSentAt: sent, now: at(2026, 12, 10, 22) }).due, true);
});

test('a missed evening run is caught up the next morning, then the evening runs again', () => {
  const sent = at(2026, 12, 8, 22, 1);
  const morning = runDue({ time: '22:00', lastSentAt: sent, now: at(2026, 12, 10, 8, 30) });
  assert.equal(morning.due, true);
  assert.deepEqual(morning.slot, at(2026, 12, 9, 22));
  const caughtUp = at(2026, 12, 10, 8, 35);
  assert.equal(runDue({ time: '22:00', lastSentAt: caughtUp, now: at(2026, 12, 10, 12) }).due, false);
  assert.equal(runDue({ time: '22:00', lastSentAt: caughtUp, now: at(2026, 12, 10, 22) }).due, true);
});

test('a manual run earlier in the day does not cancel the scheduled digest', () => {
  const manual = at(2026, 12, 9, 18);
  assert.equal(runDue({ time: '22:00', lastSentAt: manual, now: at(2026, 12, 9, 20) }).due, false);
  assert.equal(runDue({ time: '22:00', lastSentAt: manual, now: at(2026, 12, 9, 22) }).due, true);
});

test('no record or a bad record means due', () => {
  assert.equal(runDue({ time: '08:00', lastSentAt: null, now: at(2026, 12, 9, 10) }).due, true);
  assert.equal(runDue({ time: '08:00', lastSentAt: 'not a date', now: at(2026, 12, 9, 10) }).due, true);
  assert.equal(runDue({ time: '08:00', lastSentAt: at(2026, 12, 9, 8, 2).toISOString(), now: at(2026, 12, 9, 10) }).due, false);
});

test('nextRunAt still points at the next daily time', () => {
  assert.deepEqual(nextRunAt('22:00', at(2026, 12, 9, 22, 30)), at(2026, 12, 10, 22));
});
