/**
 * The digest when a profile exists: only what this person can actually apply
 * to, renowned programs first, every card saying why it qualifies.
 */
import { deadlineBadge, hostOf } from './digest.js';
import { actionLinks, firstShown, stateOf } from './decisions.js';
import { matchItem, openQuestions, passReasons } from './match.js';
import { ageOn } from './profile.js';
import { dateKey, daysUntil, escapeHtml } from './util.js';

const TIER_LABEL = { 1: 'Flagship', 2: 'Selective', 3: 'Solid' };
const DROP_LABEL = {
  level: 'university/PhD-level',
  country: 'nationality-restricted',
  online: 'online-only',
  age: 'wrong age',
  funding: 'not fully funded',
};

function shortList(values, max = 3) {
  return values.slice(0, max).join(' · ');
}

function catalogCard(result, now) {
  const { entry, cycle } = result;
  const deadline = cycle.deadline ?? null;
  const badge = deadline
    ? deadlineBadge({ deadline }, now)
    : { text: cycle.label, tone: cycle.status === 'opening' ? 'soon' : 'neutral' };
  if (deadline && !cycle.confirmed) badge.text = `${badge.text} · from last cycle, confirm`;
  const notes = [];
  if (entry.confidence < 0.6) notes.push('Some details came from secondary sources — confirm on the official page.');
  if (entry.eligibility?.notes) notes.push(entry.eligibility.notes);
  if (result.live?.changedAt && daysUntil(result.live.changedAt.slice(0, 10), now) >= -3) {
    notes.unshift(`Official page changed: ${result.live.signal ?? 'new deadline'}${result.live.deadline ? ` (deadline ${result.live.deadline})` : ''}.`);
  }
  return {
    kind: 'catalog',
    id: entry.id,
    title: entry.name,
    url: entry.applyUrl || entry.url,
    infoUrl: entry.url,
    host: hostOf(entry.applyUrl || entry.url),
    meta: [entry.host, entry.location].filter(Boolean).join(' · '),
    tier: entry.tier,
    tierLabel: TIER_LABEL[entry.tier] ?? null,
    badge,
    when: entry.cycle?.programDates ?? null,
    cost: result.cost,
    why: shortList(passReasons(result.checks).filter((text) => text !== result.cost), 3),
    questions: shortList(openQuestions(result.checks), 2),
    note: notes.slice(0, 2).join(' '),
    deadline,
    year: result.year,
    score: result.score,
    actionLabel: `Apply on ${shortHost(entry.applyUrl || entry.url)}`,
  };
}

function itemCard(item, match, now) {
  const actionUrl = item.applyUrl || item.url;
  return {
    kind: 'item',
    id: item.id,
    title: item.title,
    url: item.url,
    host: hostOf(item.url),
    meta: [item.sourceName, item.location, item.category].filter(Boolean).join(' · '),
    badge: deadlineBadge(item, now),
    when: item.eventDate ?? null,
    cost: match.checks.funding.text,
    why: shortList(passReasons(match.checks).filter((text) => text !== match.checks.funding.text), 3),
    questions: shortList(openQuestions(match.checks), 2),
    note: item.sourceType === 'instagram' && !item.applyUrl ? 'Instagram post: use the link in bio.' : '',
    deadline: item.deadline ?? null,
    firstSeen: item.firstSeen,
    score: match.score,
    actionUrl,
    actionLabel: `Apply on ${shortHost(actionUrl)}`,
  };
}

function byDeadline(a, b) {
  const left = a.deadline ? daysUntil(a.deadline) : Number.POSITIVE_INFINITY;
  const right = b.deadline ? daysUntil(b.deadline) : Number.POSITIVE_INFINITY;
  if (left !== right) return left - right;
  return (b.score ?? 0) - (a.score ?? 0);
}

const savedFirst = (a, b) => Number(Boolean(b.saved)) - Number(Boolean(a.saved)) || byDeadline(a, b);

/**
 * Host for button labels: "european-youth-event.europarl.europa.eu" → "europa.eu".
 * Short hosts stay as they are; "ox.ac.uk"-style suffixes keep three labels.
 */
function shortHost(url) {
  const host = hostOf(url);
  if (!host || host.length <= 24) return host;
  const labels = host.split('.');
  const keep = labels.length >= 3 && labels.at(-1).length === 2 && labels.at(-2).length <= 3 ? 3 : 2;
  return labels.slice(-keep).join('.');
}

export const programKey = (id) => `p:${id}`;

/**
 * Build the tracker-style digest.
 *
 * Every card belongs to one bucket, decided in this order:
 *   hidden (dismissed or snoozed by you) → applied → due soon (≤14 days)
 *   → new to you → your list → coming up → plan ahead → maybe.
 * Open items stay on "your list" every day until the deadline passes or you
 * act on them; "new" means first shown to you, not first scraped.
 *
 * @param {object} args
 * @param {object[]} args.accepted   stored fully-funded items
 * @param {object[]} args.catalog    evaluateCatalog() results
 * @param {object}   args.decisions  loadDecisions() result
 * @param {boolean|object} args.links  false to omit action links, or actionLinks() options
 */
export function preparePersonalDigest({
  now = new Date(),
  profile,
  accepted = [],
  catalog = [],
  decisions = { items: {}, shown: {} },
  stats = {},
  changes = [],
  links = {},
}) {
  const today = dateKey(now);
  const open = accepted.filter((item) => !item.dropped && (!item.deadline || (daysUntil(item.deadline, now) ?? 0) >= 0));
  const known = new Set(catalog.map((result) => result.entry.id));

  const listed = [];
  const comingUp = [];
  const planAhead = [];
  const maybe = [];
  const dropped = {};

  for (const item of open) {
    if (item.catalogId && known.has(item.catalogId)) continue; // shown as its catalog card
    const match = matchItem(item, profile, { now });
    if (match.verdict === 'eligible') listed.push(itemCard(item, match, now));
    else if (match.verdict === 'unclear') maybe.push(itemCard(item, match, now));
    else {
      const key = match.blockers[0]?.key ?? 'other';
      dropped[key] = (dropped[key] ?? 0) + 1;
    }
  }
  for (const result of catalog) {
    const card = () => ({ ...catalogCard(result, now), key: programKey(result.entry.id) });
    if (result.verdict === 'eligible') {
      if (result.cycle.status === 'open' && result.cycle.deadline) listed.push(card());
      else if (result.cycle.status === 'closed') planAhead.push(card());
      else comingUp.push(card());
    } else if (result.verdict === 'later') planAhead.push(card());
    else if (result.verdict === 'unclear' && result.entry.tier >= 1 && result.cycle.status !== 'closed') maybe.push(card());
  }

  // Apply your decisions.
  const hidden = { dismissed: 0, snoozed: 0 };
  const applied = [];
  const decorate = (cards) =>
    cards.filter((card) => {
      card.key ??= card.id;
      const state = stateOf(decisions, card.key, now);
      if (state === 'dismissed' || state === 'snoozed') {
        hidden[state] += 1;
        return false;
      }
      if (state === 'applied') {
        applied.push({ ...card, state });
        return false;
      }
      card.saved = state === 'saved';
      const shown = firstShown(decisions, card.key);
      card.isNew = !shown || shown === today;
      return true;
    });
  const pool = {
    listed: decorate(listed),
    comingUp: decorate(comingUp),
    planAhead: decorate(planAhead),
    maybe: decorate(maybe),
  };

  const placed = new Set();
  const take = (cards, predicate) =>
    cards.filter((card) => {
      if (placed.has(card.key) || !predicate(card)) return false;
      placed.add(card.key);
      return true;
    });

  const dueSoon = take([...pool.listed, ...pool.comingUp], (card) => card.deadline && daysUntil(card.deadline, now) <= 14).sort(savedFirst);
  const fresh = take(pool.listed, (card) => card.isNew).sort(byDeadline);
  const yourList = take(pool.listed, () => true).sort(savedFirst);
  const upcoming = take(pool.comingUp, () => true).sort((a, b) => Number(Boolean(b.saved)) - Number(Boolean(a.saved)) || b.score - a.score);
  const later = take(pool.planAhead, () => true).sort((a, b) => b.score - a.score).slice(0, 8);
  const unsure = take(pool.maybe, () => true).sort((a, b) => b.score - a.score).slice(0, profile.maxUnclear ?? 5);

  // Action links (signed, handled by the hosted site), when configured.
  const linkOptions = links === false ? null : { now, ...(links ?? {}) };
  const attach = (cards, actions) => {
    if (!linkOptions) return cards;
    for (const card of cards) {
      card.actions = actionLinks(card.key, card.title, actions ? { ...linkOptions, actions } : linkOptions);
    }
    return cards;
  };
  for (const cards of [dueSoon, fresh, yourList, upcoming, later, unsure]) attach(cards);
  attach(applied, ['undo']);

  const sections = [];
  const push = (key, title, note, items, compact = false) => {
    if (items.length) sections.push({ key, title, note, items, compact });
  };
  push('due', 'Due soon', 'Deadlines in the next 14 days. Saved items first.', dueSoon);
  push('new', 'New for you', 'Open now and new to you. Each one fits your age, nationality, school year and in-person rule.', fresh);
  push('list', 'Your list', 'Still open. These stay here until the deadline passes or you act on them.', yourList, true);
  push('upcoming', 'Coming up', 'You qualify; the next deadline is not out yet. Worth preparing now.', upcoming, true);
  push('later', 'Plan ahead', 'Too young this cycle, or this cycle just closed.', later, true);
  push('maybe', 'Maybe', 'Nothing rules you out, but the page does not say enough to be sure.', unsure, true);
  push('applied', 'Applied', 'Tracking what you applied to.', applied, true);

  const urgentNames = dueSoon.filter((card) => daysUntil(card.deadline, now) <= 7);
  const age = ageOn(profile, now);
  const shownKeys = [...dueSoon, ...fresh, ...yourList, ...upcoming, ...later, ...unsure].map((card) => card.key);

  return {
    mode: 'personal',
    day: today,
    dateLabel: now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
    shortDate: now.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }),
    profileLine: [
      `Age ${age}`,
      profile.residence,
      profile.classOf ? `class of ${profile.classOf}` : null,
      profile.formats.includes('online') ? null : 'in person',
      profile.fees === 'fully-funded' ? 'fully funded only' : profile.fees === 'aid-covers-full' ? 'free or aid covers it all' : 'any cost',
    ]
      .filter(Boolean)
      .join(' · '),
    sections,
    changes,
    shownKeys,
    urgentNames: urgentNames.map((card) => ({ title: card.title, days: daysUntil(card.deadline, now) })),
    counts: {
      dueSoon: dueSoon.length,
      new: fresh.length,
      list: dueSoon.length + fresh.length + yourList.length,
      upcoming: upcoming.length,
      applied: applied.length,
      hidden: hidden.dismissed + hidden.snoozed,
      hiddenDetail: hidden,
      forYou: pool.listed.length,
      fullyFundedOpen: open.length,
      dropped,
      ...stats,
    },
    empty: sections.length === 0,
  };
}

/* ------------------------------------------------------------------------ */
/* Rendering                                                                */
/* ------------------------------------------------------------------------ */

const SHORT_NAMES = { 'Yale Young Global Scholars': 'YYGS', 'Yale Young Global Scholars (YYGS)': 'YYGS' };

function shortName(title) {
  if (SHORT_NAMES[title]) return SHORT_NAMES[title];
  const clean = title.replace(/\s*\([^)]*\)\s*$/, '').replace(/\s+20\d\d(?:\/\d{2,4})?\b.*$/, '').trim() || title;
  if (clean.length <= 42) return clean;
  const cut = clean.slice(0, 42);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 24)).replace(/[\s,:;–-]+$/, '')}…`;
}

export function personalSubject(digest) {
  const parts = ['Scholarship Watcher'];
  const soonest = [...digest.urgentNames].sort((a, b) => a.days - b.days)[0];
  if (soonest) {
    const name = shortName(soonest.title);
    parts.push(soonest.days <= 0 ? `${name} closes today` : `${name} closes in ${soonest.days} day${soonest.days === 1 ? '' : 's'}`);
  }
  if (digest.counts.new) parts.push(`${digest.counts.new} new for you`);
  parts.push(`${digest.counts.list} on your list`);
  parts.push(digest.shortDate);
  return parts.join(' · ');
}

function droppedLine(counts) {
  const entries = Object.entries(counts.dropped ?? {}).filter(([, value]) => value > 0).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return '';
  return `Filtered out for you: ${entries.map(([key, value]) => `${value} ${DROP_LABEL[key] ?? key}`).join(', ')}.`;
}

function funnelLine(counts) {
  const parts = [];
  if (counts.sourceCount) parts.push(`${counts.sourceCount} sources`);
  if (counts.scanned !== undefined) parts.push(`${counts.scanned} posts scanned`);
  parts.push(`${counts.fullyFundedOpen} fully funded and open`);
  if (counts.catalogChecked) parts.push(`${counts.catalogChecked} official pages re-checked`);
  if (counts.hidden) parts.push(`${counts.hidden} hidden by you`);
  if (counts.sourceErrors) parts.push(`${counts.sourceErrors} source(s) failed`);
  return parts.join(' · ');
}

function pills(card) {
  return [card.isNew && card.state !== 'applied' ? 'NEW' : null, card.saved ? 'SAVED' : null, card.tierLabel].filter(Boolean);
}

function textCard(card, compact) {
  const tags = pills(card);
  const lines = [`• ${card.title}${tags.length ? `  [${tags.join(' · ')}]` : ''}`];
  lines.push(`  ${card.badge.text}${card.when && compact ? ` · ${card.when}` : ''}`);
  if (!compact && card.meta) lines.push(`  ${card.meta}`);
  if (!compact && card.when) lines.push(`  When: ${card.when}`);
  if (card.cost) lines.push(`  Cost: ${card.cost}`);
  if (!compact && card.why) lines.push(`  You qualify: ${card.why}`);
  if (card.questions) lines.push(`  Check: ${card.questions}`);
  if (!compact && card.note) lines.push(`  Note: ${card.note}`);
  lines.push(`  ${card.actionUrl ?? card.url}`);
  if (card.actions?.length) lines.push(`  ${card.actions.map((action) => `${action.label}: ${action.url}`).join('\n  ')}`);
  return lines.join('\n');
}

export function personalText(digest) {
  const { counts } = digest;
  const out = [];
  out.push(`SCHOLARSHIP WATCHER — ${digest.dateLabel}`);
  out.push(`For you: ${digest.profileLine}`);
  out.push(`${counts.dueSoon} due soon · ${counts.new} new · ${counts.list} on your list · ${counts.upcoming} coming up`);
  out.push(funnelLine(counts));
  const dropped = droppedLine(counts);
  if (dropped) out.push(dropped);
  out.push('');
  for (const change of digest.changes ?? []) out.push(`! ${change}`);
  if (digest.changes?.length) out.push('');
  if (digest.empty) out.push('Nothing you qualify for today. The watcher ran and checked every source.');
  for (const section of digest.sections) {
    out.push(section.title.toUpperCase());
    out.push(section.note);
    out.push('');
    for (const card of section.items) out.push(textCard(card, section.compact), '');
  }
  out.push('—');
  out.push('Apply only on the official host domain. Funding, deadlines and eligibility change: confirm on the official page.');
  out.push('Generated locally by scholarship-watcher.');
  return out.join('\n');
}

/* Email colours: solid equivalents of the dashboard's tokens (email clients handle rgba poorly). */
const FONT = "Satoshi,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const C = {
  page: '#fcfcfc',
  ink: '#1a1a1a',
  text: '#2a2b23',
  soft: '#555650',
  muted: '#6e6f68',
  line: '#e3e3e0',
  lineStrong: '#bdbdb9',
  teal: '#3ec6b8',
  tealInk: '#0a7a6f',
  amberInk: '#8a5300',
  onDarkMuted: '#b3b3b3',
  onDarkLine: '#3a3a3a',
};
const BADGE = {
  urgent: `background:#d93036;color:#ffffff;`,
  soon: `background:#ffb224;color:${C.ink};`,
  open: `background:${C.teal};color:${C.ink};`,
  neutral: `background:#ebebeb;color:${C.ink};`,
};
const TAG = {
  NEW: `background:${C.teal};color:${C.ink};`,
  SAVED: `background:${C.ink};color:#ffffff;`,
};

function tagsHtml(card) {
  return pills(card)
    .map((text) =>
      TAG[text]
        ? `<span style="display:inline-block;font-family:${FONT};font-size:12px;font-weight:500;line-height:1.3;border-radius:4px;padding:3px 8px;margin-right:6px;${TAG[text]}">${text === 'NEW' ? 'New' : 'Saved'}</span>`
        : `<span style="display:inline-block;font-family:${FONT};font-size:12px;font-weight:500;color:${C.muted};">${escapeHtml(text)}</span>`,
    )
    .join('');
}

function factRow(label, value, color = C.soft) {
  if (!value) return '';
  return `<tr>
        <td class="fl" valign="top" width="96" style="padding:3px 12px 3px 0;font-family:${FONT};font-size:14px;line-height:1.45;color:${C.muted};">${escapeHtml(label)}</td>
        <td valign="top" style="padding:3px 0;font-family:${FONT};font-size:14px;line-height:1.45;color:${color};">${escapeHtml(value)}</td>
      </tr>`;
}

function buttonHtml(href, label, primary = false) {
  const style = primary
    ? `background:${C.ink};color:#ffffff;border:1px solid ${C.ink};`
    : `background:transparent;color:${C.ink};border:1px solid ${C.lineStrong};`;
  return `<a href="${escapeHtml(href)}" style="display:inline-block;font-family:${FONT};font-size:14px;font-weight:500;line-height:1;text-decoration:none;border-radius:4px;padding:11px 14px;margin:0 6px 6px 0;white-space:nowrap;${style}">${escapeHtml(label)}</a>`;
}

function actionsHtml(card) {
  const main = buttonHtml(card.actionUrl ?? card.url, card.state === 'applied' ? 'Open' : String(card.actionLabel ?? 'Open').replace(/\s*→\s*$/, ''), true);
  const extra = (card.actions ?? []).map((action) => buttonHtml(action.url, action.label)).join('');
  return `<div style="margin-top:16px;">${main}${extra}</div>`;
}

function htmlCard(card, compact) {
  const tags = tagsHtml(card);
  const badge = card.badge?.text
    ? `<div style="margin-top:12px;"><span style="display:inline-block;font-family:${FONT};font-size:13px;font-weight:500;line-height:1.35;border-radius:4px;padding:6px 10px;${BADGE[card.badge.tone] ?? BADGE.neutral}">${escapeHtml(card.badge.text)}</span></div>`
    : '';
  const facts = [
    factRow('When', card.when),
    factRow('Cost', card.cost),
    compact ? '' : factRow('You qualify', card.why, C.tealInk),
    factRow('Check', card.questions, C.amberInk),
    compact ? '' : factRow('Note', card.note),
  ].join('');
  return `
  <tr><td style="padding:${compact ? '20px' : '28px'} 0;border-bottom:1px solid ${C.line};">
    ${tags ? `<div style="margin-bottom:10px;">${tags}</div>` : ''}
    <a href="${escapeHtml(card.url)}" style="font-family:${FONT};font-size:${compact ? 17 : 19}px;line-height:1.25;font-weight:500;letter-spacing:-0.2px;color:${C.ink};text-decoration:none;">${escapeHtml(card.title)}</a>
    ${card.meta && !compact ? `<div style="font-family:${FONT};font-size:14px;line-height:1.45;color:${C.muted};margin-top:4px;">${escapeHtml(card.meta)}</div>` : ''}
    ${badge}
    ${facts ? `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin-top:14px;">${facts}</table>` : ''}
    ${actionsHtml(card)}
  </td></tr>`;
}

function stat(value, label, hot = false, first = false) {
  return `<td class="st" valign="top" width="25%" style="padding:18px ${first ? '12px 22px 0' : '12px 22px 14px'};${first ? '' : `border-left:1px solid ${C.onDarkLine};`}">
          <div class="num" style="font-family:${FONT};font-size:36px;font-weight:400;line-height:1;letter-spacing:-0.8px;color:${hot ? C.teal : '#ffffff'};">${value}</div>
          <div style="font-family:${FONT};font-size:12px;line-height:1.3;color:${C.onDarkMuted};margin-top:8px;">${escapeHtml(label)}</div>
        </td>`;
}

export function personalHtml(digest) {
  const { counts } = digest;
  const headline = counts.dueSoon
    ? `${counts.dueSoon} deadline${counts.dueSoon === 1 ? '' : 's'} in the next two weeks`
    : counts.new
      ? `${counts.new} new for you`
      : 'Your list, checked again';
  const sections = digest.sections
    .map(
      (section) => `
      <tr><td style="padding:48px 0 0;">
        <div style="font-family:${FONT};font-size:26px;font-weight:500;line-height:1.1;letter-spacing:-0.7px;color:${C.ink};">${escapeHtml(section.title)} <span style="color:${C.muted};font-weight:400;">${section.items.length}</span></div>
        <div style="font-family:${FONT};font-size:14px;line-height:1.45;color:${C.muted};margin-top:8px;padding-bottom:16px;border-bottom:1px solid ${C.ink};">${escapeHtml(section.note)}</div>
      </td></tr>
      <tr><td><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${section.items.map((card) => htmlCard(card, section.compact)).join('')}</table></td></tr>`,
    )
    .join('');
  const changes = (digest.changes ?? []).length
    ? `<tr><td style="padding:32px 0 0;"><div style="font-family:${FONT};font-size:14px;line-height:1.55;color:${C.ink};background:#ffb224;border-radius:4px;padding:14px 16px;"><strong style="font-weight:700;">Changed on official pages</strong><br>${digest.changes.map(escapeHtml).join('<br>')}</div></td></tr>`
    : '';
  const empty = digest.empty
    ? `<tr><td style="padding:48px 0 8px;font-family:${FONT};font-size:18px;line-height:1.5;color:${C.muted};">Nothing you qualify for today. The watcher ran and checked every source.</td></tr>`
    : '';
  const dropped = droppedLine(counts);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>Scholarship Watcher · ${escapeHtml(digest.dateLabel)}</title>
<link href="https://api.fontshare.com/v2/css?f[]=satoshi@400,500,700&amp;display=swap" rel="stylesheet">
<style>
  @media (max-width: 600px) {
    .px { padding-left: 20px !important; padding-right: 20px !important; }
    .h1 { font-size: 32px !important; letter-spacing: -1px !important; }
    .num { font-size: 28px !important; }
    .st { padding-left: 10px !important; padding-right: 4px !important; }
    .st:first-child { padding-left: 0 !important; }
    .fl { width: 84px !important; }
  }
</style>
</head>
<body style="margin:0;padding:0;background:${C.page};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.page};">
  <tr><td align="center" style="background:${C.ink};">
    <table role="presentation" width="640" cellpadding="0" cellspacing="0" style="width:100%;max-width:640px;">
      <tr><td class="px" style="padding:28px 32px 0;font-family:${FONT};font-size:16px;font-weight:700;letter-spacing:-0.4px;color:#ffffff;">Scholarship Watcher</td></tr>
      <tr><td class="px" style="padding:40px 32px 0;">
        <div style="font-family:${FONT};font-size:14px;font-weight:500;color:${C.onDarkMuted};">${escapeHtml(digest.dateLabel)}</div>
        <div class="h1" style="font-family:${FONT};font-size:42px;font-weight:500;line-height:1.05;letter-spacing:-1.4px;color:#ffffff;margin-top:12px;">${escapeHtml(headline)}</div>
        <div style="font-family:${FONT};font-size:14px;line-height:1.45;color:${C.onDarkMuted};margin-top:14px;">${escapeHtml(digest.profileLine)}</div>
      </td></tr>
      <tr><td class="px" style="padding:32px 32px 0;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid ${C.onDarkLine};"><tr>
        ${stat(counts.dueSoon, 'Due soon', counts.dueSoon > 0, true)}${stat(counts.new, 'New', counts.new > 0)}${stat(counts.list, 'On your list')}${stat(counts.upcoming, 'Coming up')}
        </tr></table>
      </td></tr>
      <tr><td style="height:16px;line-height:16px;font-size:0;">&nbsp;</td></tr>
    </table>
  </td></tr>
  <tr><td align="center">
    <table role="presentation" width="640" cellpadding="0" cellspacing="0" style="width:100%;max-width:640px;">
      <tr><td class="px" style="padding:20px 32px 0;font-family:${FONT};font-size:13px;line-height:1.55;color:${C.muted};">${escapeHtml(funnelLine(counts))}${dropped ? `<br>${escapeHtml(dropped)}` : ''}</td></tr>
      <tr><td class="px" style="padding:0 32px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          ${changes}
          ${sections}
          ${empty}
          <tr><td style="padding:48px 0 40px;font-family:${FONT};font-size:13px;line-height:1.6;color:${C.muted};">
            <div style="font-weight:700;color:${C.ink};margin-bottom:4px;">How this list works</div>
            Everything here fits your profile. Items stay until the deadline passes or you press Save, Applied, Later (7 days) or Not for me. Each press asks you to confirm.<br>
            Apply only on the official host domain. Funding, deadlines and eligibility change, so confirm on the official page.<br><br>
            Generated locally by <a href="https://github.com/Concorde002/scholarship-watcher" style="color:${C.ink};">scholarship-watcher</a>.
          </td></tr>
        </table>
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
}
