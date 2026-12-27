/**
 * One writer at a time. Two runs at once would send two emails, and the loser
 * would overwrite what the winner saved.
 */
import { linkSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { paths } from './config.js';

export const LOCK_FILE = join(paths.data, 'run.lock');
/** Also the watchdog's limit: no healthy run holds the lock this long. */
export const MAX_LOCK_MS = 90 * 60_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

export function readLock(file = LOCK_FILE) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function isStale(file, { now, alive, maxAgeMs }) {
  const holder = readLock(file);
  if (holder) return !alive(holder.pid) || !(now - Date.parse(holder.startedAt) <= maxAgeMs);
  try {
    return now - statSync(file).mtimeMs > maxAgeMs;
  } catch {
    return true;
  }
}

/** @returns {{held: () => boolean, release: () => void}|null} null when someone else holds it */
export function acquireLock({ file = LOCK_FILE, kind = 'run', pid = process.pid, now = Date.now(), alive = pidAlive, maxAgeMs = MAX_LOCK_MS } = {}) {
  mkdirSync(dirname(file), { recursive: true });
  const record = { pid, kind, startedAt: new Date(now).toISOString() };
  // Written aside and linked into place, so the lock never exists half written.
  const temp = `${file}.${pid}`;
  writeFileSync(temp, JSON.stringify(record), { mode: 0o600 });
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        linkSync(temp, file);
        const held = () => {
          const holder = readLock(file);
          return holder?.pid === pid && holder.startedAt === record.startedAt;
        };
        return {
          held,
          release: () => {
            if (held()) unlinkSync(file);
          },
        };
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        if (!isStale(file, { now, alive, maxAgeMs })) return null;
        try {
          unlinkSync(file);
        } catch {
          // someone else removed it first
        }
      }
    }
    return null;
  } finally {
    unlinkSync(temp);
  }
}

/**
 * The lock for a digest run. A round of queue reading is waited out (it ends in
 * minutes); another digest run is not, it will send the email itself.
 */
export async function lockForRun({ timeoutMs = 20 * 60_000, pollMs = 2000, wait = sleep, ...options } = {}) {
  for (let waited = 0; ; waited += pollMs) {
    const lock = acquireLock({ ...options, kind: 'run', now: Date.now() });
    if (lock) return lock;
    if (readLock(options.file)?.kind !== 'queue' || waited >= timeoutMs) return null;
    await wait(pollMs);
  }
}
