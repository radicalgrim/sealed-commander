import {
  RARITIES, analyzeSet, cardKey, isEdhrecCsv, listCommanders, matchesColors, newestImports, parseEdhrec, parsePool,
} from './core.js';
import { searchScryfall } from './scryfall.js';

const SHARE_URL = 'https://github.com/radicalgrim/sealed-commander/upload/main/edhrec';

/* ---------- saved state (this browser only) ---------- */

const STORE = 'sealed-commander';
const BLANK = {
  pool: null, // { names, file, date }
  imports: {}, // EDHREC counts by set code, until the shared data catches up
  entered: null, // which sets are fully entered in the pool
  sort: 'newCards',
  cmd: { view: 'owned', score: 'recent', find: 'filters', set: '', colors: [], colorMode: 'exact', mono: false, extras: false, search: '', query: '' },
};
const state = structuredClone(BLANK);
try {
  const saved = JSON.parse(localStorage.getItem(STORE)) ?? {};
  for (const k of Object.keys(BLANK)) if (k in saved) state[k] = saved[k];
  state.cmd = { ...BLANK.cmd, ...saved.cmd, search: '' };
  // Rankings that no longer exist.
  if (state.sort === 'score') state.sort = BLANK.sort;
  if (state.cmd.score === 'monthly') state.cmd.score = BLANK.cmd.score;
} catch { /* unreadable or blocked storage: start fresh */ }
function save() {
  try { localStorage.setItem(STORE, JSON.stringify(state)); return true; } catch { return false; }
}

let sets = [];
let known = new Set();
let notices = [];
let shared = {}; // EDHREC data published with the site
const imports = () => newestImports(Object.values(shared), Object.values(state.imports));
const owned = () => new Set((state.pool?.names ?? []).map(cardKey));
const today = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/* ---------- small helpers ---------- */

// Builds elements with text nodes only, so card names from files are never treated as HTML.
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat(9).filter((x) => x != null && x !== false));
  return el;
}
const icon = (s) => h('img', { class: 'set-icon', src: s.icon, alt: '' });
const pct = (x) => `${Math.round(x * 100)}%`;
const day = (iso) => new Date(`${iso}T12:00`).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const pip = (c) => h('span', { class: `pip ${c}`, title: COLOR_NAMES[c] }, c);
const COLOR_NAMES = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green', C: 'Colorless' };

function segmented(label, options, current, pick) {
  return h('div', { class: 'seg', role: 'group', 'aria-label': label },
    options.map(([value, text]) => h('button', { type: 'button', id: `seg-${value}`, 'aria-pressed': String(value === current), onclick: () => pick(value) }, text)));
}
function check(id, text, checked, change) {
  return h('label', { class: 'check' }, h('input', { type: 'checkbox', id, checked, onchange: (e) => change(e.target.checked) }), text);
}
const needPool = () => h('section', { class: 'drop' },
  h('h1', {}, 'Add your card pool to get started'),
  h('p', { class: 'muted' }, 'Export your pool from Moxfield, then import the file here.'),
  h('a', { href: '#data' }, 'Go to Your data'));

/* ---------- prize packs ---------- */

const SORTS = {
  newCards: { label: 'New cards', fact: 'new cards per pack, on average', show: (v) => v.toFixed(1), max: 14 },
  rareChance: { label: 'New rare or mythic', fact: 'chance of a new rare or mythic', show: pct, max: 1 },
};

function packsPage() {
  if (!state.pool) return [needPool()];
  const keys = owned();
  const rows = sets.filter((s) => state.entered[s.code])
    .map((s) => ({ set: s, ...analyzeSet(s, keys) }))
    .sort((a, b) => b[state.sort] - a[state.sort]);
  const waiting = sets.filter((s) => !state.entered[s.code]);
  const sort = SORTS[state.sort];
  const setSort = (v) => { state.sort = v; render(); };

  const out = [];
  if (rows.length) {
    const [best, next] = rows;
    const close = next && next[state.sort] > best[state.sort] * 0.97;
    out.push(h('section', { class: 'pick' }, icon(best.set),
      h('div', {},
        h('p', { class: 'muted' }, waiting.length ? `Best prize pack of your ${rows.length} entered sets` : 'Best prize pack'),
        h('h1', {}, best.set.name),
        close && h('p', { class: 'muted' }, `Close call: ${next.set.name} is nearly as good.`)),
      h('dl', { class: 'facts num' }, Object.keys(SORTS).map((k) =>
        h('div', {}, h('dt', {}, SORTS[k].fact), h('dd', {}, SORTS[k].show(best[k])))))));
  } else {
    out.push(h('section', { class: 'drop' }, h('h1', {}, 'No sets to rank yet'),
      h('p', { class: 'muted' }, 'Mark a set as entered below once all of its cards are in your pool.')));
  }

  out.push(h('div', { class: 'stack' },
    h('div', { class: 'controls' }, h('span', { class: 'muted' }, 'Rank by'),
      segmented('Rank by', Object.entries(SORTS).map(([k, v]) => [k, v.label]), state.sort, setSort)),
    rows.length > 0 && h('ol', { class: 'ranks' }, rows.map((r, i) => rankRow(r, i, sort)))));

  if (waiting.length) {
    out.push(h('section', { class: 'waiting' }, h('h2', {}, 'Not digitized yet'),
      h('p', { class: 'muted small' }, 'These sets are left out of the ranking, because missing entries would make them look better than they are.'),
      h('ul', {}, waiting.map((s) => h('li', {}, icon(s), enteredBox(s, s.name))))));
  }
  return out;
}

function enteredBox(s, text) {
  return check(`entered-${s.code}`, text, state.entered[s.code], (on) => { state.entered[s.code] = on; render(); });
}

const openRows = new Set();
function rankRow(r, i, sort) {
  const value = r[state.sort];
  const groups = [...RARITIES, 'bonus'].filter((k) => r.progress[k].total);
  return h('li', {}, h('details', {
    open: openRows.has(r.set.code),
    ontoggle: (e) => { if (e.target.open) openRows.add(r.set.code); else openRows.delete(r.set.code); },
  },
  h('summary', { id: `row-${r.set.code}` }, h('span', { class: 'muted num' }, String(i + 1)), icon(r.set),
    h('span', {}, h('strong', {}, r.set.name), h('br'), h('span', { class: 'muted small num' }, `${r.owned} of ${r.total} cards owned`)),
    h('span', { class: 'bar', title: `${sort.show(value)} ${sort.fact}` }, h('i', { style: `width:${Math.min(100, (value / sort.max) * 100)}%` })),
    h('span', { class: 'value num' }, sort.show(value))),
  h('div', { class: 'detail' },
    h('table', { class: 'num' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Rarity'), h('th', { class: 'r' }, 'Owned'), h('th', { class: 'r' }, 'Missing'), h('th', { class: 'r' }, 'Complete'), h('th', { class: 'r' }, 'New per pack'))),
      h('tbody', {}, groups.map((k) => {
        const p = r.progress[k];
        return h('tr', {}, h('td', {}, k === 'bonus' ? 'Bonus cards' : k[0].toUpperCase() + k.slice(1)),
          h('td', { class: 'r' }, `${p.owned} / ${p.total}`), h('td', { class: 'r' }, String(p.total - p.owned)),
          h('td', { class: 'r' }, pct(p.owned / p.total)), h('td', { class: 'r' }, r.newByGroup[k].toFixed(2)));
      }))),
    enteredBox(r.set, 'All my cards from this set are entered'))));
}

/* ---------- commanders ---------- */

const SCORES = {
  recent: ['Recency boost', 'Decks, boosted up to 3.5× for new commanders and fading over about six months.'],
  decks: ['Total decks', 'EDHREC deck count with no adjustment.'],
};
const slug = (name) => cardKey(name).replace(/\//g, ' ').replace(/[^a-z0-9\s-]/g, '').trim().replace(/[\s-]+/g, '-');
const art = (id) => `https://cards.scryfall.io/art_crop/front/${id[0]}/${id[1]}/${id}.jpg`;

// Scryfall search runs on submit. Its result is a set of card keys to keep.
let lookup = { query: '', keys: null, status: '', bad: false };
async function runLookup(query) {
  query = query.trim();
  state.cmd.query = query;
  if (!query) { lookup = { query, keys: null, status: '', bad: false }; render(); return; }
  const mine = { query, keys: null, status: 'Searching Scryfall…', bad: false };
  lookup = mine;
  render();
  try {
    const r = await searchScryfall(query, [...new Set(sets.flatMap((s) => s.codes))]);
    Object.assign(mine, { keys: r.keys, status: r.warnings.join(' '), bad: r.warnings.length > 0 });
  } catch (e) {
    Object.assign(mine, { keys: new Set(), status: e.message, bad: true });
  }
  if (lookup === mine) render();
}

function commandersPage() {
  const f = state.cmd;
  if (!state.pool && f.view === 'owned') f.view = 'all';
  const set = (patch) => { Object.assign(f, patch); render(); };
  const all = listCommanders(sets, imports(), owned());
  const byQuery = f.find === 'scryfall';
  if (byQuery && f.query !== lookup.query) queueMicrotask(() => runLookup(f.query));
  const list = all.filter((c) => (f.view === 'owned' ? c.owned : c.pullable || f.extras)
    && (byQuery
      ? !lookup.keys || lookup.keys.has(c.key)
      : (!f.set || c.sets.includes(f.set))
        && matchesColors(c.colors, f.colors, f.colorMode, f.mono)
        && (!f.search || cardKey(c.name).includes(cardKey(f.search)))));
  list.sort((a, b) => (b.scores[f.score] ?? -1) - (a.scores[f.score] ?? -1) || a.name.localeCompare(b.name));

  const have = imports();
  const noData = sets.filter((s) => !have[s.code]);
  const notEntered = state.pool ? sets.filter((s) => !state.entered[s.code]) : [];
  const names = (x) => new Intl.ListFormat('en').format(x.map((s) => s.name));
  let rank = 0;

  return [
    h('h1', {}, 'Commanders by popularity'),
    h('div', { class: 'stack' },
      h('div', { class: 'controls' },
        state.pool && segmented('Which commanders', [['owned', 'Ones I own'], ['all', 'All available']], f.view, (view) => set({ view })),
        segmented('Score', Object.entries(SCORES).map(([k, v]) => [k, v[0]]), f.score, (score) => set({ score }))),
      h('p', { class: 'muted small' }, SCORES[f.score][1]),
      h('div', { class: 'controls' },
        segmented('Find by', [['filters', 'Filters'], ['scryfall', 'Scryfall search']], f.find, (find) => set({ find })),
        f.view === 'all' && check('cmd-extras', 'Include cards not in play boosters', f.extras, (extras) => set({ extras }))),
      byQuery && h('form', { class: 'controls', role: 'search', onsubmit: (e) => { e.preventDefault(); runLookup(e.target.elements.q.value); } },
        h('input', { type: 'search', id: 'cmd-query', name: 'q', class: 'query', placeholder: 'id=gwu t:elf mv<=4', 'aria-label': 'Scryfall search', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', value: f.query }),
        h('button', { type: 'submit', id: 'cmd-go', class: 'primary' }, 'Search'),
        h('a', { class: 'small', href: 'https://scryfall.com/docs/syntax', target: '_blank', rel: 'noopener' }, 'Syntax guide')),
      byQuery && lookup.status && h('p', { class: `note small ${lookup.bad ? 'bad' : ''}`, role: 'status' }, lookup.status),
      !byQuery && h('div', { class: 'controls' },
        h('input', { type: 'search', id: 'cmd-search', placeholder: 'Find a commander', 'aria-label': 'Find a commander', value: f.search, oninput: (e) => set({ search: e.target.value }) }),
        h('select', { id: 'cmd-set', 'aria-label': 'Set', onchange: (e) => set({ set: e.target.value }) },
          h('option', { value: '' }, 'All sets'), sets.map((s) => h('option', { value: s.code, selected: s.code === f.set }, s.name))),
        h('div', { class: 'controls', role: 'group', 'aria-label': 'Colors', style: 'gap:8px' },
          Object.keys(COLOR_NAMES).map((c) => h('button', {
            type: 'button', id: `pip-${c}`, class: `pip ${c}`, title: COLOR_NAMES[c], 'aria-label': COLOR_NAMES[c], 'aria-pressed': String(f.colors.includes(c)),
            onclick: () => set({ colors: f.colors.includes(c) ? f.colors.filter((x) => x !== c) : [...f.colors, c] }),
          }, c))),
        f.colors.length > 0 && !f.mono && segmented('Color match', [['exact', 'Exactly these'], ['within', 'Within these']], f.colorMode, (colorMode) => set({ colorMode })),
        check('cmd-mono', 'Mono-color only', f.mono, (mono) => set({ mono })))),
    (noData.length > 0 || (f.view === 'owned' && notEntered.length > 0)) && h('div', { class: 'stack small' },
      noData.length > 0 && h('p', { class: 'note' }, `No EDHREC data yet for ${names(noData)}. `, h('a', { href: '#data' }, 'Add it')),
      f.view === 'owned' && notEntered.length > 0 && h('p', { class: 'note' }, `Commanders you own from ${names(notEntered)} may be missing until those sets are entered.`)),
    h('p', { class: 'muted num', id: 'cmd-count', role: 'status' }, `${list.length} commander${list.length === 1 ? '' : 's'}`),
    list.length > 0 && h('div', { class: 'table-wrap' }, h('table', { class: 'cmd num' },
      h('thead', {}, h('tr', {}, h('th', { class: 'r' }, '#'), h('th', {}, h('span', { 'aria-hidden': 'true' }, '')), h('th', {}, 'Commander'), h('th', {}, 'Colors'), h('th', {}, 'Set'),
        h('th', {}, 'First released'), h('th', { class: 'r' }, 'Decks'), f.score !== 'decks' && h('th', { class: 'r' }, SCORES[f.score][0]))),
      h('tbody', {}, list.map((c) => h('tr', {},
        h('td', { class: 'r muted' }, c.decks == null ? '–' : String(++rank)),
        h('td', {}, c.img && h('img', { class: 'art', loading: 'lazy', src: art(c.img), alt: '' })),
        h('td', { class: 'name' }, h('a', { href: `https://edhrec.com/commanders/${slug(c.name)}`, target: '_blank', rel: 'noopener' }, c.name),
          f.view === 'all' && c.owned && h('span', { class: 'tag own' }, 'Owned'),
          !c.pullable && h('span', { class: 'tag' }, 'Not in play boosters')),
        h('td', {}, h('span', { class: 'pips' }, Object.keys(COLOR_NAMES).filter((x) => (c.colors || 'C').includes(x)).map(pip))),
        h('td', {}, c.sets.join(', ')),
        h('td', { class: 'muted' }, day(c.released)),
        h('td', { class: 'r' }, c.decks == null ? h('span', { class: 'muted' }, 'No data') : c.decks.toLocaleString()),
        f.score !== 'decks' && h('td', { class: 'r' }, c.decks == null ? '' : h('strong', {}, Math.round(c.scores[f.score]).toLocaleString())))))))
  ];
}

/* ---------- your data ---------- */

function dataPage() {
  const unknown = (state.pool?.names ?? []).filter((n) => !known.has(cardKey(n)));
  const have = imports();
  const unshared = sets.filter((s) => state.imports[s.code]);
  const zone = h('section', { class: 'drop' },
    h('h1', {}, 'Import files'),
    h('p', { class: 'muted' }, 'Drop your Moxfield pool or EDHREC set exports here, several at once if you like. They are saved in this browser only.'),
    h('label', { class: 'file' }, 'Choose files', h('input', { type: 'file', id: 'files', multiple: true, accept: '.csv,.txt', onchange: (e) => importFiles([...e.target.files]) })));
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', (e) => { e.preventDefault(); importFiles([...e.dataTransfer.files]); });

  return [
    zone,
    h('div', { class: 'stack', role: 'status' }, notices.map((n) => h('p', { class: `note ${n.bad ? 'bad' : ''}` }, n.text))),
    unshared.length > 0 && h('section', { class: 'note stack' },
      h('p', {}, `Only this browser has the newest EDHREC data for ${new Intl.ListFormat('en').format(unshared.map((s) => s.name))}. To give it to everyone, upload the same files to GitHub. The site updates in about a minute.`),
      h('p', {}, h('a', { href: SHARE_URL, target: '_blank', rel: 'noopener' }, 'Upload to GitHub'), h('span', { class: 'muted' }, ' (needs edit access to the project)'))),
    h('section', { class: 'stack' }, h('h2', {}, 'Card pool'),
      state.pool
        ? h('p', {}, `${state.pool.names.length} different cards, imported ${day(state.pool.date)} from ${state.pool.file}.`)
        : h('p', { class: 'muted' }, 'No pool imported yet.'),
      unknown.length > 0 && h('details', {}, h('summary', {}, `${unknown.length} card${unknown.length === 1 ? '' : 's'} not found in your sets`),
        h('p', { class: 'muted' }, unknown.join(' · ')))),
    h('section', { class: 'stack' }, h('h2', {}, 'Sets'),
      h('p', { class: 'muted small' }, 'Tick a set once all of your cards from it are in your pool. EDHREC data is shared with everyone. To refresh it, ', h('a', { href: SHARE_URL, target: '_blank', rel: 'noopener' }, 'upload new EDHREC exports to GitHub'), '.'),
      h('table', { class: 'data num' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Set'), h('th', { class: 'opt' }, 'Released'), h('th', {}, 'EDHREC data'), h('th', {}, 'Entered'))),
        h('tbody', {}, sets.map((s) => {
          const im = have[s.code];
          return h('tr', {}, h('td', {}, icon(s), s.name), h('td', { class: 'opt muted' }, day(s.released)),
            h('td', {}, im ? [day(im.date), h('span', { class: 'tag' }, state.imports[s.code] ? 'This browser only' : 'Shared')] : h('span', { class: 'muted' }, 'None')),
            h('td', {}, state.pool ? h('input', { type: 'checkbox', id: `entered-${s.code}`, 'aria-label': `${s.name} is entered`, checked: state.entered[s.code], onchange: (e) => { state.entered[s.code] = e.target.checked; render(); } }) : '–'));
        })))),
    (state.pool || Object.keys(state.imports).length > 0) && h('p', {}, h('button', {
      type: 'button',
      onclick: () => {
        if (!confirm('Remove your pool, imported EDHREC data and settings from this browser?')) return;
        Object.assign(state, structuredClone(BLANK));
        notices = [{ text: 'Your data was removed from this browser.' }];
        render();
      },
    }, 'Remove my data')),
  ];
}

async function importFiles(files) {
  notices = [];
  for (const file of files) {
    try {
      const text = await file.text();
      if (isEdhrecCsv(text)) {
        const r = parseEdhrec(text, sets, file.name, file.lastModified);
        const newer = shared[r.set]?.date >= r.date;
        if (!newer) state.imports[r.set] = r;
        notices.push(newer ? { text: `${sets.find((s) => s.code === r.set).name}: the shared EDHREC data is already this recent (${day(shared[r.set].date)}), so nothing changed.` } : { text: `${sets.find((s) => s.code === r.set).name}: EDHREC data for ${Object.keys(r.counts).length} commanders, dated ${day(r.date)}.` });
      } else {
        const names = parsePool(text);
        if (!names.length) throw new Error('No cards found. Use a Moxfield CSV or a list with lines like "1 Card Name".');
        const first = !state.entered;
        state.pool = { names, file: file.name, date: today() };
        if (first) {
          // A set with almost nothing in the pool hasn't been entered yet.
          const keys = owned();
          state.entered = Object.fromEntries(sets.map((s) => { const a = analyzeSet(s, keys); return [s.code, a.owned / a.total >= 0.1]; }));
        }
        notices.push({ text: `Card pool: ${names.length} different cards.` });
        const off = sets.filter((s) => !state.entered[s.code]);
        if (first && off.length) notices.push({ text: `Marked as not digitized yet: ${off.map((s) => s.name).join(', ')}. Tick them below when they're done.` });
      }
    } catch (e) {
      notices.push({ bad: true, text: `${file.name} wasn't imported. ${e.message}` });
    }
  }
  if (!save()) notices.push({ bad: true, text: "This browser wouldn't save your data, so it will be gone when you close the page." });
  render();
}

/* ---------- start ---------- */

const PAGES = { packs: packsPage, commanders: commandersPage, data: dataPage };
const page = document.getElementById('page');

function render() {
  save();
  const name = location.hash.slice(1) in PAGES ? location.hash.slice(1) : 'packs';
  for (const a of document.querySelectorAll('nav a')) {
    if (a.hash === `#${name}`) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  // Redrawing replaces the control in use, so put focus and the text cursor back.
  const active = document.activeElement?.id;
  const cursor = active === 'cmd-search' ? document.activeElement.selectionStart : null;
  page.replaceChildren(...PAGES[name]().filter(Boolean));
  if (active && active !== 'page') {
    const el = document.getElementById(active);
    el?.focus({ preventScroll: true });
    if (cursor != null) el?.setSelectionRange(cursor, cursor);
  }
}

addEventListener('hashchange', () => { notices = []; render(); scrollTo(0, 0); });
// A file dropped outside the drop area would otherwise replace the page.
for (const type of ['dragover', 'drop']) addEventListener(type, (e) => e.preventDefault());

try {
  const res = await fetch('data/sets.json');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  sets = data.sets;
  try {
    const r = await fetch('data/edhrec.json');
    if (r.ok) shared = await r.json();
  } catch { /* popularity shows as missing; everything else still works */ }
  for (const code of Object.keys(state.imports)) if (shared[code]?.date >= state.imports[code].date) delete state.imports[code];
  known = new Set(['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Wastes',
    ...sets.flatMap((s) => [...s.cards.map((c) => c.name), ...s.commanders.map((c) => c.name), ...s.otherCards])].map(cardKey));
  document.getElementById('built').textContent = `Card and pack data updated ${day(data.built)}.`;
  render();
} catch (e) {
  page.replaceChildren(h('p', { class: 'note bad' }, `The card data didn't load (${e.message}). Refresh the page to try again.`));
}
