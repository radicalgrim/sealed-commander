import {
  REROLL_OVER, RARITIES, SEEDED_SLOTS, analyzeSet, cardKey, isEdhrecCsv, listCommanders, matchesColors, newestImports, openSeeded, parseEdhrec, parsePool,
  rollSlot, seededOdds, seededPool,
} from './core.js';
import { cheapestPrinting, searchScryfall } from './scryfall.js';

const SHARE_URL = 'https://github.com/radicalgrim/sealed-commander/upload/main/edhrec';

/* ---------- saved state (this browser only) ---------- */

const STORE = 'sealed-commander';
const BLANK = {
  pool: null, // { names, file, date }
  imports: {}, // EDHREC counts by set code, until the shared data catches up
  entered: null, // which sets are fully entered in the pool
  prizes: [], // seeded booster slots: the latest booster, plus every card still to buy
  seedFrom: '', // set code, or '' for random sets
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
const toBuy = () => state.prizes.filter((p) => p.key && !p.done);
// Cards won but not bought yet count as owned, so they can't be won twice.
const owned = () => new Set([...(state.pool?.names ?? []).map(cardKey), ...toBuy().map((p) => p.key)]);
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
const needPool = (title, why) => h('section', { class: 'drop' },
  h('h1', {}, title),
  h('p', { class: 'muted' }, `${why} Export your pool from Moxfield, then import the file.`),
  h('a', { href: '#data' }, 'Go to Your data'));

/* ---------- prize packs ---------- */

const SORTS = {
  newCards: { label: 'New cards', fact: 'new cards per pack, on average', show: (v) => v.toFixed(1), max: 14 },
  rareChance: { label: 'New rare or mythic', fact: 'chance of a new rare or mythic', show: pct, max: 1 },
};

function packsPage() {
  if (!state.pool) return [needPool('Add your card pool to rank prize packs', 'The ranking depends on which cards you already have.')];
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

  if (rows.length) {
    const seeded = seededOdds(seededPool(rows.map((r) => r.set), keys));
    if (seeded.newCards) {
      out.push(h('p', { class: 'note num' }, `Or take a seeded booster: ${seeded.newCards.toFixed(1)} new cards on average, and a ${pct(seeded.rareChance)} chance of a new rare or mythic. `, h('a', { href: '#seeded' }, 'Open one')));
    }
  }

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

/* ---------- seeded booster ---------- */

const usd = (n) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const chance = (p) => (p ? `${Number((p * 100).toFixed(1))}%` : '–');
const setOf = (code) => sets.find((s) => s.code === code);
const seededSets = (from) => (from ? [setOf(from)] : sets.filter((s) => state.entered?.[s.code]));

let pricing = false;
const priceFailed = new Set(); // card keys to leave alone until asked again
async function fillPrices() {
  if (pricing) return;
  pricing = true;
  const next = () => toBuy().find((p) => !p.checked && !priceFailed.has(p.key));
  for (let p = next(); p; p = next()) {
    try {
      Object.assign(p, await cheapestPrinting(p.name, setOf(p.set).codes), { checked: true });
    } catch {
      priceFailed.add(p.key);
    }
    save();
    if (location.hash === '#seeded') render();
  }
  pricing = false;
}

function openBooster() {
  const opened = Date.now();
  if (opened - Math.max(0, ...state.prizes.map((p) => p.opened)) < 1000) return; // a double click
  const cards = openSeeded(seededPool(seededSets(state.seedFrom), owned()));
  // Older boosters only matter for the cards still to buy.
  state.prizes = [...toBuy(), ...cards.map((c, slot) => ({ ...c, slot, opened, from: state.seedFrom, declined: [] }))];
  render();
}

function reroll(p) {
  const declined = [...p.declined, p.key];
  const card = rollSlot(SEEDED_SLOTS[p.slot], seededPool(seededSets(p.from), owned()), new Set(declined));
  const { slot, opened, from } = p;
  state.prizes[state.prizes.indexOf(p)] = card ? { ...card, slot, opened, from, declined } : { ...p, stuck: true };
  render();
}

const rerollButton = (p, where) => !p.done && p.price > REROLL_OVER && (p.stuck
  ? h('span', { class: 'muted small' }, 'Nothing else to reroll into')
  : h('button', { type: 'button', id: `reroll-${where}-${p.opened}-${p.slot}`, 'aria-label': `Reroll ${p.name}`, onclick: () => reroll(p) }, 'Reroll'));

function priceText(p) {
  if (p.checked) return p.price == null ? 'No price listed' : usd(p.price);
  return priceFailed.has(p.key) ? 'Price not checked' : 'Checking price…';
}
const cardLink = (p) => (p.url ? h('a', { href: p.url, target: '_blank', rel: 'noopener' }, p.name) : p.name);

function pullTile(p) {
  const { base } = SEEDED_SLOTS[p.slot];
  if (!p.key) {
    return h('li', { class: 'pull' }, h('div', { class: 'card-img empty miss' }, 'Miss'),
      h('p', { class: 'muted small' }, `You already have every ${base} here.`));
  }
  return h('li', { class: 'pull' },
    p.img ? h('img', { class: 'card-img', src: `https://cards.scryfall.io/normal/front/${p.img[0]}/${p.img[1]}/${p.img}.jpg`, alt: '' })
      : h('div', { class: 'card-img empty' }, p.name),
    h('strong', {}, cardLink(p)),
    h('p', { class: 'small' }, `${cap(p.rarity)}, ${setOf(p.set)?.name ?? p.set}`,
      p.bonus && h('span', { class: 'tag' }, 'Bonus card'),
      p.rarity !== base && h('span', { class: 'tag own' }, 'Upgrade')),
    h('div', { class: 'controls num' }, p.done ? h('span', { class: 'muted' }, 'In your pool') : h('span', {}, priceText(p)), rerollButton(p, 'pull')));
}

function seededPage() {
  if (!state.pool) return [needPool('Add your card pool to open a seeded booster', 'It only gives you cards you don’t have yet.')];
  const entered = seededSets('');
  if (!entered.length) {
    return [h('section', { class: 'drop' }, h('h1', {}, 'No sets to draw from yet'),
      h('p', { class: 'muted' }, 'A seeded booster only uses sets marked as entered, so it never gives you a card you already have.'),
      h('a', { href: '#data' }, 'Go to Your data'))];
  }
  if (state.seedFrom && !entered.some((s) => s.code === state.seedFrom)) state.seedFrom = '';
  const pool = seededPool(seededSets(state.seedFrom), owned());
  const odds = seededOdds(pool);
  const buying = toBuy();
  if (buying.some((p) => !p.checked && !priceFailed.has(p.key))) queueMicrotask(fillPrices);
  const latest = Math.max(0, ...state.prizes.map((p) => p.opened));
  const pulls = state.prizes.filter((p) => p.opened === latest);
  const priced = buying.filter((p) => p.price != null);

  return [
    h('section', { class: 'stack' },
      h('h1', {}, 'Seeded booster'),
      h('p', { class: 'muted' }, 'A prize in place of a pack: up to three cards you don’t have yet, to buy yourself.'),
      h('div', { class: 'controls' },
        h('select', { id: 'seed-from', 'aria-label': 'Set to draw from', onchange: (e) => { state.seedFrom = e.target.value; render(); } },
          h('option', { value: '' }, 'Random sets'),
          entered.map((s) => h('option', { value: s.code, selected: s.code === state.seedFrom }, s.name))),
        h('button', { type: 'button', id: 'seed-open', class: 'primary', disabled: !odds.newCards, onclick: openBooster }, 'Open seeded booster')),
      !odds.newCards && h('p', { class: 'note' }, 'You have every card here. Choose another set.')),
    pulls.length > 0 && h('section', { class: 'stack' }, h('h2', {}, 'Latest booster'),
      h('ul', { class: 'pulls' }, pulls.map(pullTile))),
    h('section', { class: 'stack' }, h('h2', {}, 'To buy'),
      buying.length
        ? [
          h('p', { class: 'muted small' }, `These count as owned everywhere on this site, and leave the list once they’re in a pool you import. Prices are the cheapest printing from the card’s set on TCGplayer when it was pulled. You can reroll any card over ${usd(REROLL_OVER)}.`),
          h('div', { class: 'table-wrap' }, h('table', { class: 'cmd tight num' },
            h('thead', {}, h('tr', {}, h('th', {}, 'Card'), h('th', { class: 'opt' }, 'Set'), h('th', { class: 'opt' }, 'Rarity'), h('th', { class: 'r' }, 'Price'), h('th', {}, h('span', { 'aria-hidden': 'true' }, '')))),
            h('tbody', {}, buying.map((p) => h('tr', {},
              h('td', { class: 'name' }, cardLink(p)), h('td', { class: 'opt' }, p.set), h('td', { class: 'opt' }, cap(p.rarity)), h('td', { class: 'r' }, priceText(p)),
              h('td', {}, h('div', { class: 'controls end' }, rerollButton(p, 'buy'), h('button', {
                type: 'button', 'aria-label': `Remove ${p.name}`,
                onclick: () => {
                  if (!confirm(`Remove ${p.name} from your To buy list? It will count as a card you don't have.`)) return;
                  state.prizes = state.prizes.filter((x) => x !== p);
                  render();
                },
              }, 'Remove')))))))),
          h('div', { class: 'controls num' },
            h('span', {}, `${buying.length} card${buying.length === 1 ? '' : 's'}, ${usd(priced.reduce((a, p) => a + p.price, 0))}${priced.length < buying.length ? ' so far' : ''}`),
            h('button', {
              type: 'button', id: 'buy-copy',
              onclick: async (e) => {
                const button = e.currentTarget;
                try { await navigator.clipboard.writeText(buying.map((p) => `1 ${p.name}`).join('\n')); button.textContent = 'Copied'; } catch { button.textContent = "Couldn't copy"; }
              },
            }, 'Copy list'),
            buying.some((p) => priceFailed.has(p.key)) && h('button', { type: 'button', id: 'buy-retry', onclick: () => { priceFailed.clear(); render(); } }, 'Check prices again')),
        ]
        : h('p', { class: 'muted' }, 'Nothing to buy. Cards you pull are listed here until they’re in your pool.')),
    h('section', { class: 'stack' }, h('h2', {}, 'Your odds'),
      h('p', { class: 'muted small' }, `Based on the cards you still need from ${state.seedFrom ? setOf(state.seedFrom).name : `your ${entered.length} entered set${entered.length === 1 ? '' : 's'}`}.`),
      h('div', { class: 'table-wrap' }, h('table', { class: 'cmd tight num' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Slot'), RARITIES.map((r) => h('th', { class: 'r' }, cap(r))), h('th', { class: 'r' }, 'Miss'))),
        h('tbody', {}, odds.slots.map((s) => h('tr', {}, h('td', {}, cap(s.base)),
          RARITIES.map((r) => h('td', { class: 'r' }, chance(s.chances[r]))), h('td', { class: 'r' }, chance(s.fill > 1 - 1e-9 ? 0 : 1 - s.fill)))),
        h('tr', {}, h('td', { class: 'muted' }, 'Cards you need'), RARITIES.map((r) => h('td', { class: 'r muted' }, String(new Set(pool[r].map((c) => c.key)).size))), h('td', {})))))),
  ];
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
  const buying = new Set(toBuy().map((p) => p.key));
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
          buying.has(c.key) ? h('span', { class: 'tag own' }, 'To buy') : f.view === 'all' && c.owned && h('span', { class: 'tag own' }, 'Owned'),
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
    (state.pool || state.prizes.length > 0 || Object.keys(state.imports).length > 0) && h('p', {}, h('button', {
      type: 'button',
      onclick: () => {
        if (!confirm('Remove your pool, To buy list, imported EDHREC data and settings from this browser?')) return;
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
        const inPool = new Set(names.map(cardKey));
        const bought = toBuy().filter((p) => inPool.has(p.key));
        for (const p of bought) p.done = true;
        if (bought.length) notices.push({ text: `Now in your pool, so off your To buy list: ${bought.map((p) => p.name).join(', ')}.` });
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

const PAGES = { packs: packsPage, seeded: seededPage, commanders: commandersPage, data: dataPage };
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
