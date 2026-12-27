/**
 * The scheduled run often fires right after the computer wakes up, or while it
 * is offline. Without internet there is nothing to read and no way to send, so
 * wait for the connection instead of failing until the next hour.
 */
import { lookup } from 'node:dns/promises';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function isOnline(hosts, { resolve = lookup } = {}) {
  const answers = await Promise.allSettled(hosts.map((host) => resolve(host)));
  return answers.some((answer) => answer.status === 'fulfilled');
}

/**
 * `maxMs` counts time awake, not time on the clock. A jump in the clock means the
 * computer slept: the wait starts again, checking often while Wi-Fi comes back.
 *
 * @returns {Promise<{online: boolean, waitedMs: number}>}
 */
export async function waitForNetwork(hosts, { maxMs = 50 * 60_000, gapMs = 30_000, quickMs = 4000, quickForMs = 2 * 60_000, resolve = lookup, wait = sleep, clock = Date.now, onWait = () => {} } = {}) {
  const started = clock();
  let last = started;
  let awake = 0;
  let quickLeft = 0;
  let told = false;
  for (;;) {
    if (await isOnline(hosts, { resolve })) return { online: true, waitedMs: clock() - started };
    const elapsed = clock() - last;
    last += elapsed;
    if (elapsed > 2 * gapMs) {
      awake = 0;
      quickLeft = quickForMs;
    } else {
      awake += elapsed;
      quickLeft -= elapsed;
    }
    const gap = quickLeft > 0 ? quickMs : gapMs;
    if (awake + gap > maxMs) return { online: false, waitedMs: clock() - started };
    if (!told) {
      told = true;
      onWait();
    }
    await wait(gap);
  }
}

/** Errors that mean "never reached the mail server": trying again cannot send twice. */
export function neverConnected(reason = '') {
  return /\b(?:ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ECONNREFUSED|EDNS|getaddrinfo)\b/.test(String(reason));
}
