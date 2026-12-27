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
  if (item.started) tags.push(el('span', { class: item.flag ? 'tag tag-check' : 'tag tag-urgent', text: item.flag ? 'Check it was sent' : 'Not sent yet' }));
  if (item.isNew && !item.started && section.key !== 'applied') tags.push(el('span', { class: 'tag tag-new', text: 'New' }));
  if (item.saved) tags.push(el('span', { class: 'tag tag-saved', text: 'Saved' }));
  if (item.tierLabel) tags.push(el('span', { class: 'tier', text: item.tierLabel }));

  const facts = [
    item.step && ['Next step', item.step],
    item.past && ['Last time', item.past, 'check'],
    item.reward && ['You get', item.reward],
    item.when && ['When', item.when],
    item.cost && ['Cost', item.cost],
    item.why && ['You qualify', item.why, 'why'],
    item.questions && ['Check', item.questions, 'check'],
    item.cycleNote && ['Past dates', item.cycleNote],
    item.note && ['Note', item.note],
    item.bonus && ['Polish uni', item.bonus],
  ].filter(Boolean);
  const factList = facts.length
    ? el('dl', { class: 'facts' }, facts.flatMap(([label, value, cls]) => [el('dt', { text: label }), el('dd', { class: cls ?? null, text: value })]))
    : null;

  const controls =
    item.fromHistory
      ? []
      : section.key === 'applied'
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

  const search = `${item.title} ${item.tldr ?? ''} ${item.meta ?? ''} ${item.when ?? ''} ${item.month ?? ''}`.toLowerCase();
  return el('article', { class: `row${item.saved ? ' is-saved' : ''}`, 'data-search': search, 'data-kind': groupOf(item) }, [
    el('div', { class: 'main' }, [
      tags.length ? el('div', { class: 'tags' }, tags) : null,
      item.url ? el('a', { class: 'title', href: item.url, target: '_blank', rel: 'noopener noreferrer', text: item.title }) : el('span', { class: 'title', text: item.title }),
      item.tldr ? el('p', { class: 'tldr', text: item.tldr }) : null,
      item.meta ? el('p', { class: 'meta', text: item.meta }) : null,
      factList && section.compact ? el('details', { class: 'more' }, [el('summary', { text: 'Details' }), factList]) : factList,
    ]),
    el('div', { class: 'side' }, [
      item.badge?.text ? el('div', { class: `deadline ${toneClass(item.badge.tone)}`, text: item.badge.text }) : null,
      (item.actionUrl ?? item.url) && el('a', {
        class: 'btn btn-primary',
        href: item.actionUrl ?? item.url,
        target: '_blank',
        rel: 'noopener noreferrer',
        text: item.started ? (item.flag ? 'Check it' : 'Finish it') : (item.actionLabel ?? 'Open').replace(/\s*→\s*$/, ''),
      }),
      ...controls,
    ]),
  ]);
}

/** The filter chips: what kind of thing a row is. */
const GROUPS = [
  ['all', 'Everything'],
  ['program', 'Programs and camps'],
  ['contest', 'Competitions'],
  ['abroad', 'School abroad'],
  ['money', 'Scholarships and grants'],
];
let group = 'all';

function groupOf(item) {
  const kind = item.kindLabel ?? '';
  if (['Competition', 'Olympiad', 'Essay prize', 'Content challenge', 'Hackathon'].includes(kind)) return 'contest';
  if (['School abroad', 'Exchange'].includes(kind)) return 'abroad';
  if (['Scholarship', 'Grant', 'Fellowship'].includes(kind)) return 'money';
  return 'program';
}

/** Rows in date order, with a heading whenever the month changes. */
function rows(section) {
  let month = null;
  return section.items.flatMap((item) => {
    const head = section.timeline && item.month !== month ? el('h3', { class: 'month', text: item.month }) : null;
    month = item.month;
    return [head, row(item, section)].filter(Boolean);
  });
}

function render() {
  const digest = state.digest;
  const { counts } = digest;
  $('fy-profile').textContent = digest.profileLine;
  $('fy-date').textContent = digest.dateLabel;
  $('fy-headline').textContent = counts.deadlines
    ? `${counts.deadlines} deadline${counts.deadlines === 1 ? '' : 's'} in the next two weeks`
    : counts.toFinish
      ? `${counts.toFinish} application${counts.toFinish === 1 ? '' : 's'} to finish`
      : counts.opened
      ? `${counts.opened} just opened`
      : counts.new
      ? `${counts.new} new for you`
      : 'Your list';
  const dropped = Object.values(counts.dropped ?? {}).reduce((sum, value) => sum + value, 0);
  const lastRun = state.lastRun ? ` · Last run ${new Date(state.lastRun).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}` : '';
  $('fy-funnel').textContent = `${counts.list} open for you · ${dropped} filtered out · ${counts.hidden} hidden by you${lastRun}`;

  $('fy-stats').replaceChildren(
    ...[
      [counts.deadlines, 'Due soon', counts.deadlines > 0],
      [counts.opened + counts.new, 'New or just opened', counts.opened + counts.new > 0],
      [counts.list, 'Open for you'],
      [counts.upcoming, 'Opening next'],
      [counts.applied, 'Sent'],
    ].map(([value, label, hot]) => el('div', { class: `stat${hot ? ' is-hot' : ''}` }, [el('dt', { text: label }), el('dd', { text: String(value) })])),
  );

  $('fy-nav').replaceChildren(
    ...digest.sections.map((section) => el('a', { href: `#s-${section.key}` }, [section.title, el('span', { text: String(section.items.length) })])),
  );

  $('fy-sections').replaceChildren(
    ...digest.sections.map((section) =>
      el('section', { class: `section${section.compact ? ' is-compact' : ''}`, id: `s-${section.key}` }, [
        el('header', { class: 'section-head' }, [el('h2', { text: section.title }), el('p', { text: section.note })]),
        // The long tail stays folded until you open it or search.
        section.dashboardOnly
          ? el('details', { class: 'fold' }, [el('summary', { text: `Show ${section.items.length}` }), el('div', { class: 'rows' }, rows(section))])
          : el('div', { class: 'rows' }, rows(section)),
      ]),
    ),
  );
  $('fy-empty').hidden = !digest.empty;
  applyFilter();
}

function applyFilter() {
  const query = $('fy-search').value.trim().toLowerCase();
  for (const node of document.querySelectorAll('.row')) {
    node.hidden = (Boolean(query) && !node.dataset.search.includes(query)) || (group !== 'all' && node.dataset.kind !== group);
  }
  for (const fold of document.querySelectorAll('.fold')) {
    if (query) fold.open = true;
  }
  // Month headings and sections without a visible row would be noise.
  for (const box of document.querySelectorAll('.rows')) {
    let visible = 0;
    let head = null;
    let under = 0;
    for (const node of box.children) {
      if (node.classList.contains('month')) {
        if (head) head.hidden = under === 0;
        head = node;
        under = 0;
      } else if (!node.hidden) {
        visible += 1;
        under += 1;
      }
    }
    if (head) head.hidden = under === 0;
    box.closest('.section').hidden = visible === 0;
  }
  const any = [...document.querySelectorAll('.section')].some((section) => !section.hidden);
  $('fy-none').hidden = any || state.digest.empty;
}

function renderChips() {
  $('fy-chips').replaceChildren(
    ...GROUPS.map(([key, label]) =>
      el('button', {
        type: 'button',
        class: `chip${key === group ? ' is-on' : ''}`,
        'aria-pressed': String(key === group),
        text: label,
        onclick: () => {
          group = key;
          renderChips();
          applyFilter();
        },
      }),
    ),
  );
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
renderChips();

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
