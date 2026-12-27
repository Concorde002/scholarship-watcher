import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

dotenv.config({ path: join(ROOT, '.env'), quiet: true });

export const paths = {
  root: ROOT,
  sources: join(ROOT, 'config', 'sources.json'),
  data: join(ROOT, 'data'),
  digests: join(ROOT, 'data', 'digests'),
  store: join(ROOT, 'data', 'opportunities.json'),
  seen: join(ROOT, 'data', 'seen.json'),
  status: join(ROOT, 'data', 'status.json'),
  lastDigest: join(ROOT, 'data', 'last-digest.json'),
  env: join(ROOT, '.env'),
  logs: join(ROOT, 'data', 'logs'),
};

function bool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(value).trim());
}

function int(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** An amount that cannot be read must never mean "no limit". */
function amount(value, fallback) {
  if (value === undefined || String(value).trim() === '') return fallback;
  const parsed = Number(String(value).replace(',', '.'));
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

export function loadSources() {
  const raw = readFileSync(paths.sources, 'utf8');
  const parsed = JSON.parse(raw);
  return parsed.sources ?? [];
}

export function loadConfig() {
  const llmLimit = int(process.env.LLM_LIMIT, 120);
  return {
    // Never fewer pages than posts for the AI, or posts reach it without their page text.
    enrichLimit: Math.max(int(process.env.ENRICH_LIMIT, 120), llmLimit),
    maxAgeDays: int(process.env.MAX_AGE_DAYS, 60),
    sendEmpty: bool(process.env.SEND_EMPTY, true),
    saveWithoutEmail: bool(process.env.SAVE_WITHOUT_EMAIL, false),
    useLlm: bool(process.env.USE_LLM, false),
    onlyConferences: bool(process.env.ONLY_CONFERENCES, false),
    under18Only: bool(process.env.UNDER18_ONLY, false),
    under18Strict: bool(process.env.UNDER18_STRICT, false),
    llmModel: process.env.OPENCODE_MODEL?.trim() || '',
    llmBin: process.env.OPENCODE_BIN?.trim() || 'opencode',
    llmLimit,
    llmParallel: int(process.env.LLM_PARALLEL, 3),
    llmPageLimit: int(process.env.LLM_PAGE_LIMIT, 60),
    llmTimeoutMs: int(process.env.LLM_TIMEOUT_MS, 240_000),
    /** Claude, asked only when the free model has nothing left. Off without a model or ANTHROPIC_API_KEY. */
    paidAi: {
      model: process.env.AI_BACKUP_MODEL?.trim() || '',
      effort: process.env.AI_BACKUP_EFFORT?.trim() || 'medium',
      monthlyUsd: amount(process.env.AI_BACKUP_MONTHLY_USD, 5),
    },
    catalogCheckDays: int(process.env.CATALOG_CHECK_DAYS, 3),
    verifyLimit: int(process.env.VERIFY_LIMIT, 25),
    mailSubscribersPersonal: bool(process.env.MAIL_SUBSCRIBERS_PERSONAL, false),
    mail: {
      to: process.env.DIGEST_TO?.trim() || '',
      from: process.env.MAIL_FROM?.trim() || process.env.SMTP_USER?.trim() || '',
      smtpHost: process.env.SMTP_HOST?.trim() || '',
      smtpPort: int(process.env.SMTP_PORT, 465),
      smtpSecure: bool(process.env.SMTP_SECURE, true),
      smtpUser: process.env.SMTP_USER?.trim() || '',
      smtpPass: process.env.SMTP_PASS || '',
      resendKey: process.env.RESEND_API_KEY?.trim() || '',
    },
  };
}

export function hasEnvFile() {
  return existsSync(paths.env);
}

export function isMailConfigured(mail) {
  return Boolean(mail.to && mail.from && (mail.resendKey || (mail.smtpHost && mail.smtpUser && mail.smtpPass)));
}
