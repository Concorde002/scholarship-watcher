import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { newAiState, outOfAllowance, readPagesWithLlm, reviewWithLlm } from '../src/llm.js';
import { paidBlocked, spentThisMonth } from '../src/paid-ai.js';
import { withEnvLines } from '../src/setup.js';

const quiet = { log: () => {}, warn: () => {} };
const posts = (count) => Array.from({ length: count }, (_, i) => ({ id: `n${i}`, title: `Post ${i}`, url: `https://example.org/${i}`, sourceName: 'Test', summary: `Summary ${i}` }));
const month = (now = new Date()) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
const servers = [];
const realKey = process.env.ANTHROPIC_API_KEY;

/** Stand-ins for opencode and for Anthropic. Nothing real is called and nothing is spent. */
async function setup({ free = 'limit', paid = 'answer', monthlyUsd = 5, spent = null } = {}) {
  process.env.ANTHROPIC_API_KEY = 'sk-ant-made-up-for-this-test';
  const dir = mkdtempSync(join(tmpdir(), 'paid-ai-test-'));
  const freeCalls = join(dir, 'free-calls');
  const spendFile = join(dir, 'spend.json');
  if (spent !== null) writeFileSync(spendFile, typeof spent === 'string' ? spent : JSON.stringify({ [month()]: spent }));
  const bin = join(dir, 'opencode');
  writeFileSync(
    bin,
    `#!${process.execPath}
const fs = require('fs');
fs.appendFileSync(${JSON.stringify(freeCalls)}, JSON.stringify(Object.keys(process.env)) + '\\n');
const ids = [...process.argv.at(-1).matchAll(/^id: (\\S+)$/gm)].map((m) => m[1]);
if (${JSON.stringify(free)} === 'limit') { process.stderr.write('Free usage limit reached'); process.exit(1); }
console.log(JSON.stringify(ids.map((id) => ({ id, reason: 'free' }))));`,
  );
  chmodSync(bin, 0o755);

  const asked = [];
  const server = createServer((req, res) => {
    let text = '';
    req.on('data', (part) => (text += part));
    req.on('end', () => {
      const body = JSON.parse(text);
      asked.push({ url: req.url, body });
      const send = (status, answer) => {
        res.writeHead(status, { 'content-type': 'application/json', 'retry-after-ms': '1' });
        res.end(JSON.stringify(answer));
      };
      const fail = (status, type) => send(status, { type: 'error', error: { type, message: type } });
      if (paid === 'no-credit') return fail(402, 'billing_error');
      if (paid === 'bad-key') return fail(401, 'authentication_error');
      if (paid === 'no-model') return fail(404, 'not_found_error');
      if (paid === 'hang') return undefined;
      if (paid === 'busy-once' && asked.length === 1) return fail(429, 'rate_limit_error');
      const ids = [...body.messages[0].content.matchAll(/^id: (\S+)$/gm)].map((m) => m[1]);
      return send(200, {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: body.model,
        stop_reason: { cut: 'max_tokens', declined: 'refusal' }[paid] ?? 'end_turn',
        content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text: JSON.stringify(ids.map((id) => ({ id, reason: 'paid' }))) }],
        // One cent a call at $0.10 and $0.50 per million.
        usage: { input_tokens: 50_000, output_tokens: 10_000 },
      });
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  servers.push(server);
  return {
    config: { bin, parallel: 1, limit: 100, paid: { model: 'claude-haiku-5-5', monthlyUsd, spendFile, baseURL: `http://127.0.0.1:${server.address().port}` } },
    spendFile,
    asked,
    free: () => (existsSync(freeCalls) ? readFileSync(freeCalls, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []),
  };
}

test.after(() => {
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  if (realKey === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = realKey;
});

test('PAID-1: the free model is asked first, costs nothing, and never sees the key', async () => {
  const t = await setup({ free: 'answer' });
  const results = await reviewWithLlm(posts(20), t.config, quiet);
  assert.equal(results.size, 20);
  assert.equal(t.asked.length, 0);
  assert.equal(existsSync(t.spendFile), false);
  assert.ok(!t.free()[0].includes('ANTHROPIC_API_KEY'));
});

test('PAID-2: once the free allowance is gone Claude takes over, without losing the posts in hand', async () => {
  const t = await setup();
  const state = newAiState();
  const said = [];
  const results = await reviewWithLlm(posts(30), { ...t.config, state, onPaid: (why) => said.push(why) }, quiet);
  assert.equal(results.size, 30);
  assert.equal(results.limited, false);
  assert.ok([...results.values()].every((verdict) => verdict.reason === 'paid'));
  assert.equal(t.free().length, 1, 'the free one is not asked again in this run');
  assert.equal(said.length, 1);
  assert.equal(spentThisMonth(t.spendFile), 0.03);
  assert.equal(outOfAllowance(state), false);
});

test('PAID-3: calls already under way when the free one gives up are all taken over', async () => {
  const t = await setup();
  const said = [];
  const results = await reviewWithLlm(posts(60), { ...t.config, parallel: 6, onPaid: (why) => said.push(why) }, quiet);
  assert.equal(results.size, 60);
  assert.equal(said.length, 1);
});

test('PAID-4: the request offers no tools', async () => {
  const t = await setup();
  await reviewWithLlm(posts(1), t.config, quiet);
  assert.equal(t.asked[0].url, '/v1/messages');
  assert.deepEqual(Object.keys(t.asked[0].body).sort(), ['max_tokens', 'messages', 'model', 'output_config']);
});

test('PAID-5: it stops at the monthly limit and leaves the rest in the queue', async () => {
  const t = await setup({ monthlyUsd: 0.02 });
  const state = newAiState();
  const results = await reviewWithLlm(posts(50), { ...t.config, state }, quiet);
  assert.equal(t.asked.length, 2);
  assert.equal(results.size, 20);
  assert.equal(results.limited, true);
  assert.equal(state.stopped, 'budget');
  assert.equal(outOfAllowance(state), true);
});

test('PAID-6: a new month starts at zero', async () => {
  const t = await setup({ spent: 5 });
  assert.equal(paidBlocked(t.config.paid), 'budget');
  const next = new Date();
  next.setMonth(next.getMonth() + 1, 1);
  assert.equal(spentThisMonth(t.spendFile, next), 0);
});

test('PAID-7: a spending record that cannot be read means no spending', async () => {
  for (const spent of ['{broken', JSON.stringify({ [month()]: 'much' })]) {
    const t = await setup({ spent });
    const results = await reviewWithLlm(posts(10), t.config, quiet);
    assert.equal(results.limited, true);
    assert.equal(t.asked.length, 0);
  }
});

test('PAID-8: no credit, a refused key or an unknown model: it stops at once and the posts wait', async () => {
  for (const [paid, stopped] of [['no-credit', 'credits'], ['bad-key', 'key'], ['no-model', 'key']]) {
    const t = await setup({ paid });
    const state = newAiState();
    const results = await reviewWithLlm(posts(40), { ...t.config, state }, quiet);
    assert.equal(results.limited, true, paid);
    assert.equal(state.stopped, stopped, paid);
    assert.equal(t.asked.length, 1, paid);
  }
});

test('PAID-9: a busy server is asked again; a cut-off or declined answer is not used but is paid for', async () => {
  const busy = await setup({ paid: 'busy-once' });
  assert.equal((await reviewWithLlm(posts(5), busy.config, quiet)).size, 5);
  assert.equal(busy.asked.length, 2);
  for (const paid of ['cut', 'declined']) {
    const t = await setup({ paid });
    assert.equal((await reviewWithLlm(posts(1), t.config, quiet)).size, 0);
    assert.equal(spentThisMonth(t.spendFile), 0.01);
  }
});

test('PAID-10: a call that never answers is cut off in time and counted as if it had been answered', async () => {
  const t = await setup({ paid: 'hang' });
  const started = Date.now();
  const results = await reviewWithLlm(posts(1), { ...t.config, timeoutMs: 1500 }, quiet);
  assert.equal(results.size, 0);
  assert.ok(Date.now() - started < 8000);
  assert.ok(spentThisMonth(t.spendFile) > 0.01);
});

test('PAID-11: official pages use it too, and it is off without a model or a key', async () => {
  const t = await setup();
  await readPagesWithLlm([{ id: 'p', name: 'P', text: 'Applications are open.' }], t.config, quiet);
  assert.equal(t.asked.length, 1);

  assert.equal(paidBlocked({ model: '', monthlyUsd: 5 }), 'off');
  const off = await setup();
  delete process.env.ANTHROPIC_API_KEY;
  const state = newAiState();
  const results = await reviewWithLlm(posts(10), { ...off.config, state }, quiet);
  assert.equal(results.limited, true);
  assert.equal(state.stopped, 'limit');
  assert.equal(off.asked.length, 0);
});

test('PAID-12: a limit that is not a number means zero, never "no limit"', () => {
  const before = process.env.AI_BACKUP_MONTHLY_USD;
  const read = (value) => {
    process.env.AI_BACKUP_MONTHLY_USD = value;
    return loadConfig().paidAi.monthlyUsd;
  };
  assert.equal(read('five'), 0);
  assert.equal(read('-1'), 0);
  assert.equal(read('2,5'), 2.5);
  assert.equal(read(''), 5);
  if (before === undefined) delete process.env.AI_BACKUP_MONTHLY_USD;
  else process.env.AI_BACKUP_MONTHLY_USD = before;
});

test('PAID-13: saving a key changes its own lines only, and a new one replaces the old', () => {
  const before = '# mine\nSMTP_PASS=a b=c\n\nUSE_LLM=true\n';
  const once = withEnvLines(before, { ANTHROPIC_API_KEY: 'one', AI_BACKUP_MODEL: 'm' });
  assert.equal(once, '# mine\nSMTP_PASS=a b=c\n\nUSE_LLM=true\nANTHROPIC_API_KEY=one\nAI_BACKUP_MODEL=m\n');
  const twice = withEnvLines(`${once}ANTHROPIC_API_KEY=stray\n`, { ANTHROPIC_API_KEY: 'two' });
  assert.equal(twice, once.replace('=one', '=two'));
  assert.equal(withEnvLines('', { A: '1' }), 'A=1\n');
});
