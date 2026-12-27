/**
 * Claude, paid from the owner's Anthropic API credits, for the nights the free
 * model has nothing left.
 *
 * The request offers no tools, so a stranger's post can never make the model do
 * anything but answer. What each call cost is added up per month, and nothing
 * more is asked once the month's limit is reached.
 */
import Anthropic from '@anthropic-ai/sdk';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { paths } from './config.js';

export const SPEND_FILE = join(paths.data, 'ai-spend.json');
const MAX_ANSWER_TOKENS = 24_000;

/** Dollars per million tokens, in and out. Unknown models are counted at the highest price, so the limit holds. */
const PRICES = [
  [/^claude-haiku-5-5/, 0.1, 0.5],
  [/^claude-haiku/, 1, 5],
  [/^claude-sonnet-5/, 2, 10],
  [/^claude-opus-5-[56]/, 4, 20],
  [/./, 10, 50],
];

function costOf(model, tokensIn, tokensOut) {
  const [, priceIn, priceOut] = PRICES.find(([pattern]) => pattern.test(model));
  return (tokensIn * priceIn + tokensOut * priceOut) / 1e6;
}

/* ------------------------------------------------------------------------ */
/* What it has cost                                                         */
/* ------------------------------------------------------------------------ */

const monthKey = (now = new Date()) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

function readSpend(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  return JSON.parse(text);
}

export const spentThisMonth = (file = SPEND_FILE, now = new Date()) => Number(readSpend(file)[monthKey(now)] ?? 0);

function addSpend(usd, file = SPEND_FILE, now = new Date()) {
  const spend = readSpend(file);
  spend[monthKey(now)] = Number(((spend[monthKey(now)] ?? 0) + usd).toFixed(6));
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(spend, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, file);
}

const hasKey = () => Boolean(process.env.ANTHROPIC_API_KEY?.trim());

/** Why it may not be asked, or null. A spending record that cannot be read counts as "no". */
export function paidBlocked(paid) {
  if (!paid?.model || !hasKey()) return 'off';
  try {
    return spentThisMonth(paid.spendFile) < paid.monthlyUsd ? null : 'budget';
  } catch {
    return 'budget';
  }
}

/* ------------------------------------------------------------------------ */
/* One question, one answer                                                 */
/* ------------------------------------------------------------------------ */

const newClient = (paid) => new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY.trim(), maxRetries: 2, ...(paid.baseURL ? { baseURL: paid.baseURL } : {}) });

const stopFor = (error, stop, message) => Object.assign(new Error(message, { cause: error }), { stop });

/** @returns {Promise<string>} the model's text. An error with `.stop` means: do not ask again in this run. */
export async function askPaid(prompt, paid, { timeoutMs = 240_000, maxTokens = MAX_ANSWER_TOKENS } = {}) {
  const blocked = paidBlocked(paid);
  if (blocked) throw stopFor(null, blocked, 'The monthly limit for paid AI is reached');
  let message;
  try {
    message = await newClient(paid).messages.create(
      {
        model: paid.model,
        max_tokens: maxTokens,
        output_config: { effort: paid.effort || 'medium' },
        messages: [{ role: 'user', content: prompt }],
      },
      // The signal covers the retries too; `timeout` alone would start again with each.
      { timeout: timeoutMs, signal: AbortSignal.timeout(timeoutMs) },
    );
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) throw stopFor(error, 'key', 'Anthropic refused the API key');
    if (error instanceof Anthropic.PaymentRequiredError || error.type === 'billing_error') throw stopFor(error, 'credits', 'No Anthropic API credit left');
    if (error instanceof Anthropic.NotFoundError) throw stopFor(error, 'key', `Anthropic has no model called ${paid.model}`);
    if (error instanceof Anthropic.APIUserAbortError || error instanceof Anthropic.APIConnectionTimeoutError) {
      // It may have been answered, and billed, all the same: count the most it can have cost.
      addSpend(costOf(paid.model, prompt.length / 2, maxTokens), paid.spendFile);
      throw Object.assign(new Error(`${paid.model} timed out after ${Math.round(timeoutMs / 1000)}s`), { timedOut: true });
    }
    throw error;
  }
  const { usage } = message;
  addSpend(costOf(paid.model, usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0), usage.output_tokens), paid.spendFile);
  if (message.stop_reason === 'max_tokens') throw new Error(`${paid.model} ran out of room for its answer`);
  if (message.stop_reason === 'refusal') throw new Error(`${paid.model} declined to answer`);
  const text = message.content.filter((block) => block.type === 'text').map((block) => block.text).join('');
  if (!text) throw new Error(`${paid.model} sent an empty answer`);
  return text;
}
