import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, ROOT } from '../src/config.js';
import { logCut, markAnnounced, notJudgedYet, officialChanges, readInRounds, saveShown, secondReading, sendOnce, storeFinds, verifyCandidates } from '../src/index.js';
import { newAiState, readPagesWithLlm, reviewWithLlm } from '../src/llm.js';
import { acquireLock, lockForRun } from '../src/lock.js';
import { waitForNetwork } from '../src/network.js';
import { keepAwake, startWatchdog } from '../src/schedule.js';
import { decide, loadDecisions, saveDecisions } from '../src/decisions.js';

const tempDir = () => mkdtempSync(join(tmpdir(), 'nightly-test-'));
const quiet = { log: () => {}, warn: () => {} };

/** A stand-in for opencode: records each call and answers as `mode` says. Nothing real is ever called. */
function fakeModel(mode = 'answer') {
  const dir = tempDir();
  const bin = join(dir, 'opencode');
  writeFileSync(
    bin,
    `#!${process.execPath}
const fs = require('fs');
const prompt = process.argv.at(-1);
fs.appendFileSync(${JSON.stringify(join(dir, 'calls'))}, JSON.stringify({ args: process.argv.slice(2, -1), prompt, cwd: process.cwd(), env: process.env }) + '\\n');
const mode = ${JSON.stringify(mode)};
const ids = [...prompt.matchAll(/^id: (\\S+)$/gm)].map((match) => match[1]);
const answer = JSON.stringify(ids.map((id) => ({ id })));
if (mode === 'hang') setInterval(() => {}, 1000);
else if (mode === 'limit') { process.stderr.write('free usage limit reached'); process.exit(1); }
else if (mode === 'prose' || prompt.includes('POISON')) console.log('I cannot help with that.');
else if (mode === 'helper') {
  require('child_process').spawn('sleep', ['30'], { stdio: 'inherit' });
  process.stdout.write(answer, () => process.exit(0));
} else console.log(answer);
`,
  );
  chmodSync(bin, 0o755);
  const calls = () => (existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);
  return { bin, calls };
}

const posts = (count, extra = () => ({})) => Array.from({ length: count }, (_, i) => ({ id: `n${i}`, title: `Post ${i}`, url: `https://example.org/${i}`, sourceName: 'Test', summary: `Summary ${i}`, ...extra(i) }));

test('NIGHTLY-1/8: setup writes no AI or page budget, and pages never fall below posts', () => {
  assert.doesNotMatch(readFileSync(join(ROOT, 'src', 'setup.js'), 'utf8'), /(ENRICH|LLM)_LIMIT:\s*'/);
  const before = { ...process.env };
  process.env.LLM_LIMIT = '80';
  process.env.ENRICH_LIMIT = '30';
  assert.equal(loadConfig().enrichLimit, 80);
  process.env = before;
});

test('NIGHTLY-11: the model gets no secrets, no project folder and no tools', async () => {
  const model = fakeModel();
  process.env.SMTP_PASS_PROBE = 'x';
  const had = process.env.SMTP_PASS;
  process.env.SMTP_PASS = 'not-a-real-password';
  process.env.CLOUD_ADMIN_SECRET_PROBE = 'x';
  const results = await reviewWithLlm(posts(1), { bin: model.bin }, quiet);
  if (had === undefined) delete process.env.SMTP_PASS;
  else process.env.SMTP_PASS = had;
  delete process.env.SMTP_PASS_PROBE;
  delete process.env.CLOUD_ADMIN_SECRET_PROBE;
  assert.equal(results.size, 1);
  const [call] = model.calls();
  assert.deepEqual(Object.keys(call.env).filter((key) => /SMTP|CLOUD|RESEND|SESSION|SECRET/.test(key)), []);
  assert.ok(!call.cwd.startsWith(ROOT) && !existsSync(call.cwd), 'an empty folder, removed afterwards');
  assert.ok(call.args.includes('--standalone'));
  assert.equal(call.args[call.args.indexOf('--agent') + 1], 'watcher');
  const rules = JSON.parse(call.env.OPENCODE_CONFIG_CONTENT);
  const deny = [{ action: '*', resource: '*', effect: 'deny' }];
  assert.deepEqual(rules.permissions, deny);
  assert.deepEqual(rules.agents.watcher.permissions, deny);
});

test('NIGHTLY-12: the post keeps its own words beside the page, and a sign-in wall is left out', async () => {
  const model = fakeModel();
  const summary = 'Free summer school for ages 15-18. Travel paid. Deadline 5 February 2027.';
  const items = [
    ...posts(1, () => ({ summary, pageText: `Google Forms. Sign in to continue. To fill out this form, you must be signed in. ${'x '.repeat(120)}` })),
    { ...posts(2)[1], summary, pageText: `The programme page. ${'Real details about the school. '.repeat(10)}` },
  ];
  await reviewWithLlm(items, { bin: model.bin }, quiet);
  const { prompt } = model.calls()[0];
  const [first, second] = prompt.split('--- ITEM ').slice(1);
  assert.ok(first.includes(summary) && !first.includes('Sign in to continue'));
  assert.ok(second.includes(`post: ${summary}`) && second.includes('page: The programme page.'));
});

test('NIGHTLY-14: one post the model cannot answer costs few others', async () => {
  for (const bad of [0, 9]) {
    const model = fakeModel();
    const results = await reviewWithLlm(posts(10, (i) => (i === bad ? { title: 'POISON' } : {})), { bin: model.bin, parallel: 1 }, quiet);
    assert.ok(results.size >= 7 && !results.has(`n${bad}`), `bad post ${bad}: ${results.size} verdicts`);
    assert.equal(results.limited, false);
    assert.equal(model.calls().length, 5);
  }
});

test('a model that only ever fails is given up on after a few calls', async () => {
  const model = fakeModel('prose');
  const results = await reviewWithLlm(posts(100), { bin: model.bin, parallel: 1 }, quiet);
  assert.equal(results.limited, true);
  assert.equal(model.calls().length, 6);
});

test('NIGHTLY-2: two timeouts in a row end the asking, with no retry in halves', async () => {
  const model = fakeModel('hang');
  const state = newAiState();
  const results = await reviewWithLlm(posts(40), { bin: model.bin, parallel: 1, timeoutMs: 500, state }, quiet);
  assert.equal(results.limited, true);
  assert.equal(model.calls().length, 2);
  // The same run does not try again for the official pages.
  const pages = await readPagesWithLlm([{ id: 'p', name: 'P', text: 'x' }], { bin: model.bin, state }, quiet);
  assert.equal(pages.limited, true);
  assert.equal(model.calls().length, 2);
});

test('NIGHTLY-2: nothing runs past the deadline', async () => {
  const model = fakeModel('hang');
  const started = Date.now();
  const results = await reviewWithLlm(posts(40), { bin: model.bin, parallel: 1, timeoutMs: 60_000, deadlineAt: Date.now() + 700, minCallMs: 100 }, quiet);
  assert.ok(Date.now() - started < 3000);
  assert.equal(results.limited, true);
  assert.equal(model.calls().length, 1);
  const late = fakeModel();
  assert.equal((await reviewWithLlm(posts(3), { bin: late.bin, deadlineAt: Date.now() - 1 }, quiet)).limited, true);
  assert.equal(late.calls().length, 0);
});

test('NIGHTLY-2: a helper left holding the output does not keep the run waiting', async () => {
  const model = fakeModel('helper');
  const started = Date.now();
  const results = await reviewWithLlm(posts(1), { bin: model.bin, timeoutMs: 20_000 }, quiet);
  assert.equal(results.size, 1);
  assert.ok(Date.now() - started < 10_000);
});

test('a used-up allowance stops at the first call', async () => {
  const model = fakeModel('limit');
  const results = await reviewWithLlm(posts(30), { bin: model.bin, parallel: 1 }, quiet);
  assert.equal(results.limited, true);
  assert.equal(model.calls().length, 1);
});

test('NIGHTLY-2: the watchdog counts time awake, and the Mac is held awake', () => {
  let now = 0;
  let tick;
  let fired = 0;
  startWatchdog(60_000, () => (fired += 1), { tickMs: 10_000, clock: () => now, every: (fn) => ((tick = fn), null) });
  now += 10 * 3_600_000; // a night asleep counts as one tick at most twice over
  tick();
  assert.equal(fired, 0);
  for (let i = 0; i < 4; i += 1) {
    now += 10_000;
    tick();
  }
  assert.equal(fired, 1);
  const spawned = [];
  assert.equal(keepAwake(123, { platform: 'darwin', run: (cmd, args) => (spawned.push([cmd, args]), {}) }), true);
  assert.deepEqual(spawned[0], ['/usr/bin/caffeinate', ['-i', '-w', '123']]);
  assert.equal(keepAwake(123, { platform: 'linux' }), false);
});

test('NIGHTLY-3: one holder at a time; a dead or ancient lock is ignored', async () => {
  const file = join(tempDir(), 'run.lock');
  const alive = (pid) => pid !== 2;
  const first = acquireLock({ file, pid: 1, alive });
  assert.ok(first.held());
  assert.equal(acquireLock({ file, pid: 3, alive }), null);
  first.release();
  assert.ok(!existsSync(file));
  acquireLock({ file, pid: 2, alive });
  const next = acquireLock({ file, pid: 3, alive });
  assert.ok(next.held(), 'the holder is dead');
  const later = acquireLock({ file, pid: 4, alive, now: Date.now() + 3 * 3_600_000 });
  assert.ok(later.held() && !next.held());
  next.release();
  assert.ok(existsSync(file), 'a lock that was taken over is not removed by the old holder');
});

test('NIGHTLY-3: a digest run waits out a queue round but not another run', async () => {
  const file = join(tempDir(), 'run.lock');
  const alive = () => true;
  const round = acquireLock({ file, pid: 1, kind: 'queue', alive });
  const lock = await lockForRun({ file, pid: 2, alive, wait: async () => round.release() });
  assert.ok(lock.held());
  assert.equal(await lockForRun({ file, pid: 3, alive, wait: async () => assert.fail('must not wait for a run') }), null);
});

const emailFor = (at) => ({ digest: { day: `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}` } });

test('NIGHTLY-3: an email another run already sent is not sent again, also between retries', async () => {
  const now = () => new Date(2026, 11, 27, 22, 5);
  const startedAt = new Date(2026, 11, 27, 22, 0);
  const base = { first: emailFor(now()), startedAt, now, rebuild: () => assert.fail('same day'), retryWait: async () => {} };
  const skipped = await sendOnce({ ...base, lastSentAt: () => new Date(2026, 11, 27, 22, 2).toISOString(), send: () => assert.fail('sent twice') });
  assert.equal(skipped.result, null);
  let sent = 0;
  let last = null;
  const retried = await sendOnce({ ...base, lastSentAt: () => last, send: async () => ((sent += 1), (last = new Date(2026, 11, 27, 22, 6).toISOString()), { sent: false, reason: 'ENOTFOUND' }) });
  assert.equal(sent, 1);
  assert.equal(retried.result, null);
  const yesterday = await sendOnce({ ...base, lastSentAt: () => new Date(2026, 11, 26, 22, 2).toISOString(), send: async () => ({ sent: true }) });
  assert.equal(yesterday.result.sent, true);
  assert.equal((await sendOnce({ ...base, stillLocked: () => false, lastSentAt: () => null, send: () => assert.fail('lock lost') })).result, null);
});

test('NIGHTLY-4: after a sleep into another day the email is rebuilt before it leaves', async () => {
  const times = [new Date(2026, 11, 28, 22, 15), new Date(2026, 11, 29, 0, 5)];
  const days = [];
  const { email } = await sendOnce({
    first: emailFor(new Date(2026, 11, 27, 22, 10)),
    startedAt: new Date(2026, 11, 27, 22, 0),
    now: () => times.shift(),
    lastSentAt: () => null,
    rebuild: (at) => emailFor(at),
    retryWait: async () => {},
    send: async (mail) => (days.push(mail.digest.day), { sent: days.length > 1, reason: 'ENETUNREACH' }),
  });
  assert.deepEqual(days, ['2026-12-28', '2026-12-29']);
  assert.equal(email.digest.day, '2026-12-29');
});

test('NIGHTLY-5: only rows that are in the email are announced', () => {
  const store = { items: { a: { id: 'a', announced: false }, b: { id: 'b', announced: false }, c: { id: 'c', announced: true } } };
  markAnnounced(store, ['a', 'p:x']);
  assert.deepEqual(Object.values(store.items).map((item) => item.announced), [true, false, true]);
  markAnnounced(store, null); // the generic digest names no keys
  assert.equal(store.items.b.announced, true);
  const found = storeFinds({ items: {} }, [{ id: 'n', title: 'New one', url: 'https://example.org/n' }], new Date());
  assert.equal(found.items.n.announced, false);
});

const school = { id: 's1', title: 'Fully funded summer school for high school students', url: 'https://example.org/s', sourceName: 'Test', sourceType: 'rss', summary: 'Fully funded summer school for high school students. No application fee.' };

function memoryDisk() {
  const disk = { seen: { seen: {} }, store: { items: {} }, judged: {}, queue: [structuredClone(school)] };
  disk.io = {
    loadSeen: () => structuredClone(disk.seen),
    loadStore: () => structuredClone(disk.store),
    loadJudged: () => structuredClone(disk.judged),
    loadQueue: () => structuredClone(disk.queue),
    saveSeen: (seen) => (disk.seen = seen),
    saveStore: (store) => (disk.store = store),
    saveVerdicts: ({ reviewed, waiting }, judged) => {
      disk.queue = waiting;
      for (const item of reviewed) judged[item.id] = true;
      disk.judged = judged;
    },
  };
  return disk;
}

const night = (disk, review, extra = {}) =>
  readInRounds({ io: disk.io, perRound: 10, rounds: 1, context: {}, fetchPageText: async () => '', review, lock: () => ({ release() {} }), ...extra });

const verdict = (fields) => async (items) => new Map(items.map((item) => [item.id, { id: item.id, fullyFunded: true, applicationFee: false, kind: 'camp', ...fields }]));
const aiDown = async () => Object.assign(new Map(), { limited: true });

test('NIGHTLY-6/13: a post listed by keywords while the AI was down is read the next night', async () => {
  const disk = memoryDisk();
  await night(disk, aiDown);
  assert.ok(disk.store.items.s1, 'listed on keywords');
  assert.ok(disk.seen.seen.s1);
  assert.equal(notJudgedYet([school], disk.seen, disk.judged, disk.queue).queue.length, 1, 'still owed its AI reading');
  disk.store.items.s1.announced = true; // it went out in that night's email
  await night(disk, verdict({ fullyFunded: false }));
  assert.ok(disk.store.items.s1.dropped, 'the AI can take it back');
  assert.equal(disk.queue.length, 0);
});

test('NIGHTLY-13: a second reading that agrees does not make the row new again', async () => {
  const disk = memoryDisk();
  await night(disk, aiDown);
  disk.store.items.s1.announced = true;
  const found = await night(disk, verdict({}));
  assert.equal(found, 0);
  assert.equal(disk.store.items.s1.announced, true);
  assert.equal(disk.store.items.s1.verifiedBy, 'opencode');
});

test('queue reading gives way to a due digest or another run', async () => {
  for (const extra of [{ digestDue: () => true }, { lock: () => null }]) {
    const disk = memoryDisk();
    await night(disk, () => assert.fail('must not read'), extra);
    assert.equal(disk.queue.length, 1);
  }
});

test('queue reading tries a post once in a sitting', async () => {
  const disk = memoryDisk();
  let asked = 0;
  await night(disk, async (items) => ((asked += items.length), new Map([['other', {}]])), { rounds: 5 });
  assert.equal(asked, 1);
  assert.equal(disk.queue[0].tries, 1);
});

/** Offline, then asleep for ten hours, then Wi-Fi back a few seconds after the lid opens. */
test('NIGHTLY-7: a wait that slept through the night keeps polling after it wakes', async () => {
  let now = 0;
  let wokeAt = null;
  const result = await waitForNetwork(['a'], {
    clock: () => now,
    wait: async (ms) => {
      if (wokeAt === null) wokeAt = now += 10 * 3_600_000;
      else now += ms;
    },
    resolve: async () => {
      if (wokeAt === null || now - wokeAt < 5000) throw new Error('ENOTFOUND');
      return {};
    },
  });
  assert.equal(result.online, true);
  assert.ok(now - wokeAt < 10_000, 'found within seconds of the network returning');
});

test('NIGHTLY-9: the changed box comes from the saved state, so a failed send keeps the news', () => {
  const catalog = [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }, { id: 'c', name: 'Gamma' }];
  const state = {
    a: { change: 'deadline-out', changedAt: '2026-12-27T21:00:00Z', deadline: '2027-02-01' },
    b: { change: 'opened', changedAt: '2026-12-27T21:00:00Z' },
    c: { change: 'closed', changedAt: '2026-12-20T21:00:00Z' },
  };
  const lines = officialChanges(state, catalog, Date.parse('2026-12-26T21:00:00Z'));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^Alpha: .*deadline 2027-02-01$/);
});

test('NIGHTLY-10: a button pressed during the run survives the save', () => {
  const file = join(tempDir(), 'decisions.json');
  const disk = { load: () => loadDecisions(file), save: (value) => saveDecisions(value, file) };
  disk.save(disk.load());
  const pressed = disk.load();
  decide(pressed, 'p:yygs', 'applied');
  disk.save(pressed);
  saveShown(['abc'], new Date(2026, 11, 27), disk);
  assert.equal(disk.load().items['p:yygs'].action, 'applied');
  assert.equal(disk.load().shown.abc, '2026-12-27');
});

test('a queued post still in its feed keeps its tries and its place in the queue', () => {
  const queued = { ...school, tries: 2, queuedOn: '2026-12-01' };
  const { unseen } = notJudgedYet([school], { seen: {} }, {}, [queued]);
  assert.equal(unseen[0].tries, 2);
  assert.equal(unseen[0].queuedOn, '2026-12-01');
});

test('a keyword re-reading does not undo what the AI said', () => {
  const now = new Date(2026, 11, 27, 22, 0);
  const keyword = { ...school, status: 'accepted', deadline: '2027-03-01' };
  const store = storeFinds({ items: {} }, [{ ...keyword, deadline: '2027-02-01', verifiedBy: 'opencode' }], now);
  store.items.s1.dropped = 'Charges a fee.';
  storeFinds(store, [keyword], now);
  assert.equal(store.items.s1.dropped, 'Charges a fee.');
  assert.equal(store.items.s1.deadline, '2027-02-01');
  storeFinds(store, [{ ...keyword, edition: '2028' }], now);
  assert.equal(store.items.s1.dropped, null, 'a new edition is judged afresh');
});

test('a guessed deadline stays marked in the store, and goes when the AI turns it down', async () => {
  const now = new Date(2026, 11, 27, 22, 0);
  const store = storeFinds({ items: {} }, [{ ...school, status: 'accepted', lane: 'funded', deadline: '2027-02-15', deadlineInferred: true, deadlineUnconfirmed: true }], now);
  assert.equal(store.items.s1.deadlineUnconfirmed, true);
  const profile = { birthDate: '2009-08-20', nationality: 'PL', residence: 'PL' };
  const review = async (items) =>
    new Map(items.map((item) => [item.id, { id: item.id, fullyFunded: true, applicationFee: false, kind: 'camp', highSchool: true, deadline: null }]));
  await verifyCandidates(store, profile, { verifyLimit: 5, llmLimit: 5 }, { now, useLlm: true, fetchPage: async () => 'Fully funded summer school for high school students. Apply by 15 February. No application fee.', review });
  assert.equal(store.items.s1.verifiedBy, 'opencode');
  assert.equal(store.items.s1.deadline, null);
  assert.equal(store.items.s1.deadlineUnconfirmed, false);
});

test('a yearless date on a candidate page is read from when the post was found', async () => {
  const store = { items: { s1: { ...school, firstSeen: '2026-12-01', deadline: null } } };
  await verifyCandidates(store, { birthDate: '2009-08-20', nationality: 'PL', residence: 'PL' }, { verifyLimit: 5 }, { now: new Date(2026, 11, 27), useLlm: false, fetchPage: async () => 'Fully funded summer school. Application deadline: 15 December. No application fee.' });
  assert.ok(store.items.s1.dropped, '15 December 2026 has passed; without the post date it would read as 2027');
});

test('rows cut from a source are named in the log', () => {
  const lines = [];
  logCut([{ source: { name: 'Big list' }, truncated: 7 }, { source: { name: 'Small' }, truncated: 0 }], (line) => lines.push(line));
  assert.deepEqual(lines, ['Big list: 7 rows cut (raise maxItems)']);
});

test('a listed post the AI names as a tracked program is handed to that program', () => {
  const store = { items: { s1: { ...school } } };
  secondReading(store, [], new Map([['yygs', { id: 's1' }], ['rsi', { id: 'not-listed' }]]));
  assert.equal(store.items.s1.catalogId, 'yygs');
  assert.deepEqual(Object.keys(store.items), ['s1']);
});

test('a row only the keywords judged is read by the AI once, even with no page to open', async () => {
  const rows = () => ({ items: { m1: { ...school, id: 'm1', url: '', title: 'Fully funded scholarship 2027', summary: 'Fully funded. For everyone.', tldr: null, pageCheckedAt: '2026-12-20', verifiedBy: 'heuristic', lane: 'funded', deadline: '2027-02-01' } } });
  const asked = [];
  const review = async (items) => {
    asked.push(...items.map((item) => item.id));
    return new Map(items.map((item) => [item.id, { id: item.id, fullyFunded: true, applicationFee: false, kind: 'scholarship', highSchool: false, educationLevels: ['graduate'], tldr: null, deadline: '2027-02-01' }]));
  };
  const profile = { birthDate: '2009-08-20', nationality: 'PL', residence: 'PL', educationLevel: 'high-school' };
  const store = rows();
  const run = (useLlm) => verifyCandidates(store, profile, { verifyLimit: 5, llmLimit: 5 }, { now: new Date(2026, 11, 27), useLlm, fetchPage: async () => '', review });
  await run(false);
  assert.deepEqual(asked, [], 'without the AI there is nothing new to learn');
  await run(true);
  await run(true);
  assert.deepEqual(asked, ['m1']);
  assert.deepEqual(store.items.m1.levels, ['graduate']);
});

test('a second look that merely leaves something out does not take a free contest off the list', async () => {
  const profile = { birthDate: '2009-08-20', nationality: 'PL', residence: 'PL', educationLevel: 'high-school' };
  const look = async (answer) => {
    const store = { items: { c1: { ...school, id: 'c1', lane: 'open', kind: 'competition', verifiedBy: 'opencode', pageCheckedAt: null, tldr: 'Free contest.' } } };
    await verifyCandidates(store, profile, { verifyLimit: 5, llmLimit: 5 }, { now: new Date(2026, 11, 27), useLlm: true, fetchPage: async () => 'Contest for high school students. Entry is free.', review: async (items) => new Map(items.map((item) => [item.id, { id: item.id, fullyFunded: false, applicationFee: false, kind: 'competition', ...answer }])) });
    return Boolean(store.items.c1.dropped);
  };
  assert.equal(await look({ highSchool: null }), false);
  assert.equal(await look({ highSchool: false }), true);
});
