/**
 * From raw posts to verdicts.
 *
 *   new posts + last night's queue
 *     → triage   (not an opportunity, or clearly for someone else: remembered, skipped)
 *     → reposts  (the same call on five sites is judged once)
 *     → pages    (read the page behind the best ones)
 *     → AI       (the best `llmLimit`; the rest wait in the queue)
 *
 * Nothing is dropped silently: every post ends up judged or queued.
 */
import { classify, mergeVerdict } from './analyze.js';
import { findProgram } from './catalog.js';
import { officialLinkFromHtml } from './fetch-sources.js';
import { matchItem } from './match.js';
import { groupReposts, judgeKey, triage } from './triage.js';
import { isRealPage, mapLimit } from './util.js';

const MAX_TRIES = 3;

export function pageUrlOf(item) {
  const social = item.sourceType === 'telegram' || item.sourceType === 'instagram';
  return social ? item.applyUrl ?? null : item.url;
}

export async function readPages(items, { fetchPageText, limit = 90 }) {
  let read = 0;
  const targets = items.filter((item) => pageUrlOf(item)).slice(0, limit);
  await mapLimit(targets, 8, async (item) => {
    try {
      const url = pageUrlOf(item);
      const text = await fetchPageText(url, {
        max: 20_000,
        onHtml: (html) => {
          item.applyUrl ??= officialLinkFromHtml(html, url);
        },
      });
      if (text && text.length > 200 && isRealPage(text)) {
        item.pageText = text;
        item.pageCheckedAt = new Date().toISOString().slice(0, 10);
        read += 1;
      }
    } catch {
      // the post itself still says something
    }
  });
  return { targets: targets.length, read };
}

/**
 * @param {object[]} posts     unseen posts, with ids
 * @param {object} deps        { fetchPageText, review } - `review(items)` returns Map id → verdict, or null when AI is off
 */
export async function judgePosts(posts, { queue = [], judged = {}, sources = new Map(), catalog = [], profile = null, now = new Date(), llmLimit = 90, enrichLimit = 90 }, { fetchPageText, review = null }) {
  const byId = new Map();
  const queued = new Map(queue.map((item) => [judgeKey(item), item]));
  for (const item of [...posts, ...queue]) {
    if (byId.has(item.id) || judged[judgeKey(item)]) continue;
    // A post still in its feed replaces the queued copy, but not how long and how often it has tried.
    const old = queued.get(judgeKey(item));
    if (old?.tries !== undefined) item.tries = old.tries;
    if (old?.queuedOn) item.queuedOn = old.queuedOn;
    byId.set(item.id, item);
  }
  const all = [...byId.values()];

  const verdicts = { skipped: [], reposts: [], ruled: [], reviewed: [], waiting: [] };
  const mentions = new Map();
  const candidates = [];
  for (const item of all) {
    item.triage = triage(item, sources.get(item.sourceId), { now });
    const program = catalog.length ? findProgram(item.title, catalog) : null;
    if (program) {
      // News about a program we already track: a hint to re-read its page tonight.
      item.catalogId = program.id;
      const known = mentions.get(program.id);
      if (!known || String(item.publishedAt ?? '') > String(known.publishedAt ?? '')) mentions.set(program.id, item);
      verdicts.ruled.push(item);
      continue;
    }
    if (item.triage.score <= -10) verdicts.skipped.push(item);
    else candidates.push(item);
  }
  candidates.sort((a, b) => b.triage.score - a.triage.score || Date.parse(b.publishedAt ?? 0) - Date.parse(a.publishedAt ?? 0) || 0);
  const { leaders, reposts } = groupReposts(candidates);
  verdicts.reposts = reposts;

  // Posts that could be for this person go to the AI; the rest keep the old keyword rule.
  const pool = [];
  const rest = [];
  for (const item of leaders) {
    const quick = classify(item, { now });
    // A contest for school students that just closed is back next year: the AI says when. The rest is over.
    const over = quick.status === 'expired';
    if (over && !(review && item.triage.school)) {
      rest.push(quick);
      continue;
    }
    // Keyword facts are often misread ("under age 20" as "20+"), so they mostly order the queue.
    // Format never counts here: only the AI knows that something is a contest entered from home.
    const blocked = Boolean(profile) && matchItem({ ...quick, status: 'accepted', lane: 'funded', applicationFee: null, fullyFunded: true }, profile, { now }).blockers.some((blocker) => blocker.key !== 'online');
    const promising = item.triage.school || quick.status === 'accepted' || quick.status === 'review';
    item.triage.doubtful = blocked || !promising || over;
    // They rule a post out only when nothing says it is for school students.
    if (review && item.triage.score >= 0 && (!blocked || item.triage.school)) pool.push(item);
    else rest.push(quick);
  }
  // Clear ones first; the sort is stable, so score and date still decide within each half.
  pool.sort((a, b) => Number(a.triage.doubtful) - Number(b.triage.doubtful));

  const tonight = pool.slice(0, llmLimit);
  const waiting = pool.slice(llmLimit);
  const pages = await readPages(tonight, { fetchPageText, limit: enrichLimit });
  const classified = tonight.map((item) => classify(item, { now }));
  const answers = review && classified.length ? await review(classified) : new Map();
  const aiDown = classified.length > 0 && answers.size === 0;
  // No answer because the allowance ran out is not the post's fault: it keeps its three tries.
  const outOfAi = aiDown || Boolean(answers.limited);

  const done = [];
  for (const [index, item] of classified.entries()) {
    const verdict = answers.get(item.id);
    if (verdict) {
      const merged = mergeVerdict(item, verdict);
      verdicts.reviewed.push(tonight[index]);
      // Now that it has its real name, it may be a program we already track.
      const program = merged.title !== item.title && catalog.length ? findProgram(merged.title, catalog) : null;
      if (program) {
        if (!mentions.has(program.id)) mentions.set(program.id, { ...tonight[index], title: merged.title });
        continue;
      }
      done.push(merged);
    } else if (outOfAi && item.status === 'accepted' && tonight[index].triage.school) {
      // No AI tonight: better the keyword verdict than nothing, as long as the post speaks to school students.
      // The AI still gets its turn tomorrow, and can take it back.
      done.push({ ...item, provisional: true });
      waiting.push(tonight[index]);
    } else {
      const tries = (tonight[index].tries ?? 0) + (outOfAi ? 0 : 1);
      if (tries >= MAX_TRIES) {
        done.push(item);
        verdicts.ruled.push(tonight[index]);
      } else waiting.push({ ...tonight[index], tries });
    }
  }
  for (const item of rest) verdicts.ruled.push(item);
  verdicts.waiting = waiting;

  return {
    classified: [...done, ...rest],
    verdicts,
    mentions,
    stats: {
      new: all.length,
      skipped: verdicts.skipped.length,
      reposts: reposts.length,
      ruled: rest.length,
      pagesRead: pages.read,
      reviewed: verdicts.reviewed.length,
      waiting: waiting.length,
      aiDown,
      limited: Boolean(answers.limited),
    },
  };
}
