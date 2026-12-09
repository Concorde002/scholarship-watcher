// "For you" view: the same list as the daily email, with working buttons.
const $ = (id) => document.getElementById(id);
let state = null;
let lastAction = null;
let toastTimer = null;

const ACTIONS = [
  { action: 'save', label: 'Save', active: 'Saved' },
  { action: 'applied', label: 'Applied' },
  { action: 'snooze', label: 'Later' },
];

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of [].concat(children)) if (child) node.append(child);
  return node;
}

function toneClass(tone) {
  return { urgent: 'tone-urgent', soon: 'tone-soon', open: 'tone-open' }[tone] ?? '';
}

function row(item, section) {
  const tags = [];
  if (item.isNew && section.key !== 'applied') tags.push(el('span', { class: 'tag tag-new', text: 'New' }));
  if (item.saved) tags.push(el('span', { class: 'tag tag-saved', text: 'Saved' }));
  if (item.tierLabel) tags.push(el('span', { class: 'tier', text: item.tierLabel }));

  const facts = [
    item.when && ['When', item.when],
    item.cost && ['Cost', item.cost],
    item.why && ['You qualify', item.why, 'why'],
    item.questions && ['Check', item.questions, 'check'],
    item.note && !section.compact && ['Note', item.note],
  ].filter(Boolean);

  const controls =
    section.key === 'applied'
      ? [el('button', { type: 'button', class: 'quiet', text: 'Not applied', onclick: () => act(item, 'undo') })]
      : [
          el(
            'div',
            { class: 'actions' },
            ACTIONS.map(({ action, label, active }) => {
              const on = action === 'save' && item.saved;
              return el('button', {
                type: 'button',
                class: `btn${on ? ' is-on' : ''}`,
                'aria-pressed': action === 'save' ? String(Boolean(on)) : null,
                text: on ? active : label,
                onclick: () => act(item, on ? 'undo' : action),
              });
            }),
          ),
          el('button', { type: 'button', class: 'quiet', text: 'Not for me', onclick: () => act(item, 'dismiss') }),
        ];

  const search = `${item.title} ${item.meta ?? ''} ${item.when ?? ''}`.toLowerCase();
  return el('article', { class: `row${item.saved ? ' is-saved' : ''}`, 'data-search': search }, [
    el('div', { class: 'main' }, [
      tags.length ? el('div', { class: 'tags' }, tags) : null,
      el('a', { class: 'title', href: item.url, target: '_blank', rel: 'noopener noreferrer', text: item.title }),
      item.meta ? el('p', { class: 'meta', text: item.meta }) : null,
      facts.length
        ? el('dl', { class: 'facts' }, facts.flatMap(([label, value, cls]) => [el('dt', { text: label }), el('dd', { class: cls ?? null, text: value })]))
        : null,
    ]),
    el('div', { class: 'side' }, [
      item.badge?.text ? el('div', { class: `deadline ${toneClass(item.badge.tone)}`, text: item.badge.text }) : null,
      el('a', {
        class: 'btn btn-primary',
        href: item.actionUrl ?? item.url,
        target: '_blank',
        rel: 'noopener noreferrer',
        text: (item.actionLabel ?? 'Open').replace(/\s*→\s*$/, ''),
      }),
      ...controls,
    ]),
  ]);
}

function render() {
  const digest = state.digest;
  const { counts } = digest;
  $('fy-profile').textContent = digest.profileLine;
  $('fy-date').textContent = digest.dateLabel;
  $('fy-headline').textContent = counts.dueSoon
    ? `${counts.dueSoon} deadline${counts.dueSoon === 1 ? '' : 's'} in the next two weeks`
    : counts.new
      ? `${counts.new} new for you`
      : 'Your list';
  const dropped = Object.values(counts.dropped ?? {}).reduce((sum, value) => sum + value, 0);
  const lastRun = state.lastRun ? ` · Last run ${new Date(state.lastRun).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}` : '';
  $('fy-funnel').textContent = `${counts.fullyFundedOpen} fully funded and open · ${dropped} filtered out for you · ${counts.hidden} hidden by you${lastRun}`;

  $('fy-stats').replaceChildren(
    ...[
      [counts.dueSoon, 'Due soon', counts.dueSoon > 0],
      [counts.new, 'New', counts.new > 0],
      [counts.list, 'On your list'],
      [counts.upcoming, 'Coming up'],
      [counts.applied, 'Applied'],
    ].map(([value, label, hot]) => el('div', { class: `stat${hot ? ' is-hot' : ''}` }, [el('dt', { text: label }), el('dd', { text: String(value) })])),
  );

  $('fy-nav').replaceChildren(
    ...digest.sections.map((section) => el('a', { href: `#s-${section.key}` }, [section.title, el('span', { text: String(section.items.length) })])),
  );

  $('fy-sections').replaceChildren(
    ...digest.sections.map((section) =>
      el('section', { class: `section${section.compact ? ' is-compact' : ''}`, id: `s-${section.key}` }, [
        el('header', { class: 'section-head' }, [el('h2', { text: section.title }), el('p', { text: section.note })]),
        el('div', { class: 'rows' }, section.items.map((item) => row(item, section))),
      ]),
    ),
  );
  $('fy-empty').hidden = !digest.empty;
  applyFilter();
}

function applyFilter() {
  const query = $('fy-search').value.trim().toLowerCase();
  for (const node of document.querySelectorAll('.row')) {
    node.hidden = Boolean(query) && !node.dataset.search.includes(query);
  }
}

const DONE = {
  save: 'Saved',
  applied: 'Marked as applied',
  snooze: 'Hidden for 7 days',
  dismiss: 'Removed',
  undo: 'Back on your list',
};

const shortTitle = (title) => (title.length > 48 ? `${title.slice(0, 47).trimEnd()}…` : title);

async function send(key, action, title) {
  const response = await fetch('/api/decide', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key, action, title }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

async function act(item, action) {
  try {
    const previous = item.saved ? 'save' : null;
    state = await send(item.key, action, item.title);
    lastAction = action === 'undo' ? null : { item, undo: previous ?? 'undo' };
    render();
    toast(`${DONE[action]} · ${shortTitle(item.title)}`, Boolean(lastAction));
  } catch (error) {
    toast(`Could not save that: ${error.message}`, false);
  }
}

const TOAST_MS = 10000;

function hideToastLater(ms = TOAST_MS) {
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('fy-toast').hidden = true), ms);
}

function toast(text, undoable) {
  $('fy-toast-text').textContent = text;
  $('fy-toast-undo').hidden = !undoable;
  $('fy-toast').hidden = false;
  hideToastLater();
}

// Keep the toast up while the pointer or keyboard focus is on it.
$('fy-toast').addEventListener('mouseenter', () => clearTimeout(toastTimer));
$('fy-toast').addEventListener('mouseleave', () => hideToastLater(4000));
$('fy-toast').addEventListener('focusin', () => clearTimeout(toastTimer));

$('fy-toast-undo').addEventListener('click', async () => {
  if (!lastAction) return;
  const { item, undo } = lastAction;
  lastAction = null;
  try {
    state = await send(item.key, undo, item.title);
    render();
    toast('Undone.', false);
  } catch (error) {
    toast(`Could not undo: ${error.message}`, false);
  }
});
$('fy-search').addEventListener('input', applyFilter);

async function load() {
  try {
    const response = await fetch('/api/foryou', { cache: 'no-store' });
    state = await response.json();
    if (!state.profile) {
      window.location.href = '/status';
      return;
    }
    render();
  } catch (error) {
    $('fy-funnel').textContent = `Could not load: ${error.message}`;
  }
}

load();
setInterval(() => document.visibilityState === 'visible' && load(), 60_000);
