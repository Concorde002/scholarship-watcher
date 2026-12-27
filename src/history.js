/**
 * What you already applied to, from a private file that never leaves this
 * computer (config/applications.json, gitignored).
 *
 * It does three things: keeps unfinished applications in front of you, brings
 * back the ones that slipped with the date they reopen, and stops the digest
 * from offering something you have already sent.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from './config.js';
import { findProgram } from './catalog.js';
import { dateKey, daysUntil } from './util.js';

export const HISTORY_FILE = join(paths.root, 'config', 'applications.json');

/**
 * todo       started, not sent
 * waiting    sent, or qualified for the next stage
 * won        got it (joined, funded, awarded); with `again` it comes back for renewal
 * no         rejected
 * missed     never sent, sent late, dropped out
 */
export const HISTORY_STATUS = ['todo', 'waiting', 'won', 'no', 'missed'];

const isIso = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value ?? ''));

export function normalizeHistory(raw) {
  return {
    id: String(raw.id),
    programId: raw.programId ?? null,
    name: String(raw.name ?? raw.id),
    kind: raw.kind ?? null,
    url: raw.url ?? null,
    status: HISTORY_STATUS.includes(raw.status) ? raw.status : 'no',
    when: raw.when ?? null,
    result: raw.result ?? null,
    lesson: raw.lesson ?? null,
    again: raw.again === true,
    nextDate: isIso(raw.nextDate) ? raw.nextDate : null,
    nextStep: raw.nextStep ?? null,
    flag: raw.flag ?? null,
    tldr: raw.tldr ?? null,
    opensOn: isIso(raw.opensOn) ? raw.opensOn : null,
    opensApprox: raw.opensApprox !== false,
    deadline: isIso(raw.deadline) ? raw.deadline : null,
  };
}

export function loadHistory({ file = HISTORY_FILE, warn = console.warn } = {}) {
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return (parsed.applications ?? []).filter((item) => item?.id).map(normalizeHistory);
  } catch (error) {
    warn(`config/applications.json could not be read (${error.message}). Continuing without your application history.`);
    return [];
  }
}

function programFor(item, catalog) {
  if (item.programId) return catalog.find((entry) => entry.id === item.programId) ?? null;
  return findProgram(item.name, catalog);
}

/** Catalog programs whose page should be read every day because of your history. */
export function historyHotIds(history, catalog) {
  return history
    .filter((item) => item.status === 'todo' || item.status === 'waiting' || item.again)
    .map((item) => programFor(item, catalog)?.id)
    .filter(Boolean);
}

const plusYear = (iso) => `${Number(iso.slice(0, 4)) + 1}${iso.slice(4)}`;

function rollForward(iso, now, keepDays = 30) {
  let date = iso;
  for (let guard = 0; guard < 4 && daysUntil(date, now) < -keepDays; guard += 1) date = plusYear(date);
  return date;
}

/** With no closing date, something that opened this recently may still be running. */
const RUNNING_DAYS = 183;

/** The next date from your own notes, for when the catalog has none. */
function nextFromNotes(item, now, today) {
  const approx = item.opensApprox;
  if (item.deadline && item.deadline >= today && (!item.opensOn || item.opensOn <= today)) return { date: item.deadline, kind: 'deadline', approx };
  if (item.opensOn && !item.deadline) {
    const date = rollForward(item.opensOn, now, RUNNING_DAYS);
    return { date, kind: date < today ? 'opened' : 'opens', approx };
  }
  if (item.opensOn) {
    let date = rollForward(item.opensOn, now);
    if (item.deadline < today && date <= item.deadline) date = plusYear(date);
    return { date, kind: 'opens', approx };
  }
  return item.deadline ? { date: rollForward(item.deadline, now), kind: 'deadline', approx: true } : null;
}

/**
 * @param {object[]} evaluated evaluateCatalog() results
 * @returns {{todo: object[], waiting: object[], again: object[], past: Map<string, object>, submitted: Set<string>}}
 *   `past` and `submitted` are keyed by catalog program id.
 */
export function evaluateHistory(history, evaluated = [], { now = new Date() } = {}) {
  const today = dateKey(now);
  const byProgram = new Map(evaluated.map((result) => [result.entry.id, result]));
  const entries = evaluated.map((result) => result.entry);
  const out = { todo: [], waiting: [], again: [], past: new Map(), submitted: new Set() };

  for (const item of history) {
    const entry = programFor(item, entries);
    const result = entry ? byProgram.get(entry.id) : null;
    const linked = { ...item, result: item.result, program: result ?? null, programId: entry?.id ?? null, url: item.url ?? entry?.applyUrl ?? entry?.url ?? null };
    if (entry && !out.past.has(entry.id)) out.past.set(entry.id, linked);

    if (item.status === 'todo') {
      // Unsent work never drops off by itself: once its dates pass, the digest asks what happened.
      // The earlier of the two comes first: a later "next step" must not hide the deadline.
      const dates = [item.nextDate, item.deadline].filter(Boolean).sort();
      const due = dates.find((date) => date >= today) ?? null;
      const overdue = !due && dates.length > 0;
      out.todo.push({ ...linked, due, overdue, passedOn: overdue ? dates.at(-1) : null });
      continue;
    }
    if (item.status === 'waiting') {
      out.waiting.push(linked);
      if (entry) out.submitted.add(entry.id);
      continue;
    }
    if (!item.again) {
      if (entry && item.status === 'won') out.submitted.add(entry.id);
      continue;
    }
    const cycle = result?.cycle ?? null;
    // A program ruled out for its cost is not followed closely: your own note of the date comes first.
    let next = (result?.verdict === 'ineligible' ? nextFromNotes(item, now, today) : null) ?? cycle?.next ?? null;
    // The catalog often knows only the month. Your own note of the day is better when it falls in the same weeks.
    if (next?.approx && next.kind === 'opens' && item.opensOn) {
      const own = rollForward(item.opensOn, now);
      const gap = daysUntil(own, now) - daysUntil(next.date, now);
      if (gap > 0 && gap <= 45) next = { ...next, date: own };
    }
    next ??= nextFromNotes(item, now, today);
    out.again.push({ ...linked, next });
  }
  return out;
}
