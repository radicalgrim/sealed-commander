import {
  BASICS, REROLL_OVER, RARITIES, SEEDED_SLOTS, analyzeSet, cardKey, isEdhrecCsv, listCommanders, matchesColors, newestImports, openSeeded, parseEdhrec, parsePool,
  rollSlot, seededOdds, seededPool, setsInPool,
} from './core.js';
import { cheapestPrinting, searchScryfall } from './scryfall.js';

const SHARE_URL = 'https://github.com/radicalgrim/sealed-commander/upload/main/edhrec';

/* ---------- saved state (this browser only) ---------- */

const STORE = 'sealed-commander';
const BLANK = {
  pool: null, // { names, count, date }
  imports: {}, // EDHREC counts by set code, until the shared data catches up
  poolSets: [], // codes of the sets found in the pool, which are legal by default
  legal: {}, // sets the user switched on or off by hand, by code: these win over poolSets
  skipped: false, // whether setup went on without a pool
  confirmed: false, // whether setup is finished
  prizes: [], // seeded booster slots: the latest booster, plus every card still to buy
  seedFrom: '', // set code, or '' for random sets
  sort: 'newCards',
  cmd: { view: 'owned', score: 'recent', find: 'filters', set: '', colors: [], colorMode: 'exact', mono: false, extras: false, search: '', query: '' },
};
const state = structuredClone(BLANK);
let oldEntered = null; // from before sets were marked as legal
try {
  const saved = JSON.parse(localStorage.getItem(STORE)) ?? {};
  for (const k of Object.keys(BLANK)) if (k in saved) state[k] = saved[k];
  if (saved.pool && !('confirmed' in saved)) { state.confirmed = true; oldEntered = saved.entered; }
  state.cmd = { ...BLANK.cmd, ...saved.cmd, search: '' };
  // Rankings that no longer exist.
  if (state.sort === 'score') state.sort = BLANK.sort;
  if (state.cmd.score === 'monthly') state.cmd.score = BLANK.cmd.score;
} catch { /* unreadable or blocked storage: start fresh */ }
function save() {
  try { localStorage.setItem(STORE, JSON.stringify(state)); return true; } catch { return false; }
}

let sets = []; // sets with pack data
let allSets = []; // every set, newest first
let known = new Set();
let notices = []; // { where: 'pool' or 'edhrec', text, bad }
const isLegal = (s) => state.legal[s.code] ?? state.poolSets.includes(s.code);
const legalSets = () => sets.filter(isLegal);
const legalWithoutPacks = () => allSets.filter((s) => isLegal(s) && !setOf(s.code));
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
const nameList = (x) => new Intl.ListFormat('en').format(x.map((s) => s.name));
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
const noPacksNote = () => {
  const missing = legalWithoutPacks();
  return missing.length > 0 && h('p', { class: 'note' }, `This site has no pack data yet for ${nameList(missing)}, so prize packs, seeded boosters and commanders leave ${missing.length === 1 ? 'it' : 'them'} out.`);
};

const noPoolNote = (effect) => !state.pool && h('p', { class: 'note' }, `You haven’t imported a card pool yet, so ${effect}. `, h('a', { href: '#options' }, 'Import your card pool'));

/* ---------- prize packs ---------- */

const SORTS = {
  newCards: { label: 'New cards', fact: 'new cards per pack, on average', show: (v) => v.toFixed(1), max: 14 },
  rareChance: { label: 'New rare or mythic', fact: 'chance of a new rare or mythic', show: pct, max: 1 },
};

function packsPage() {
  const keys = owned();
  const rows = legalSets()
    .map((s) => ({ set: s, ...analyzeSet(s, keys) }))
    .sort((a, b) => b[state.sort] - a[state.sort]);
  const sort = SORTS[state.sort];
  const setSort = (v) => { state.sort = v; render(); };

  const out = [];
  if (rows.length) {
    out.push(noPoolNote('cards you already own are counted as new'));
    const [best, next] = rows;
    const close = next && next[state.sort] > best[state.sort] * 0.97;
    out.push(h('section', { class: 'pick' }, icon(best.set),
      h('div', {},
        h('p', { class: 'muted' }, rows.length > 1 ? `Best prize pack of your ${rows.length} legal sets` : 'Best prize pack'),
        h('h1', {}, best.set.name),
        close && h('p', { class: 'muted' }, `Close call: ${next.set.name} is nearly as good.`)),
      h('dl', { class: 'facts num' }, Object.keys(SORTS).map((k) =>
        h('div', {}, h('dt', {}, SORTS[k].fact), h('dd', {}, SORTS[k].show(best[k])))))));
  } else {
    out.push(h('section', { class: 'drop' }, h('h1', {}, 'No sets to rank yet'),
      h('p', { class: 'muted' }, 'Prize packs come from the sets that are legal in your game.'),
      h('a', { href: '#options' }, 'Choose legal sets')));
  }

  if (rows.length) out.push(h('div', { class: 'stack' },
    h('div', { class: 'controls' }, h('span', { class: 'muted' }, 'Rank by'),
      segmented('Rank by', Object.entries(SORTS).map(([k, v]) => [k, v.label]), state.sort, setSort)),
    h('ol', { class: 'ranks' }, rows.map((r, i) => rankRow(r, i, sort)))));

  if (rows.length) {
    const seeded = seededOdds(seededPool(rows.map((r) => r.set), keys));
    if (seeded.newCards) {
      out.push(h('p', { class: 'note num' }, `Or take a seeded booster: ${seeded.newCards.toFixed(1)} new cards on average, and a ${pct(seeded.rareChance)} chance of a new rare or mythic. `, h('a', { href: '#seeded' }, 'Open one')));
    }
  }

  out.push(noPacksNote());
  return out;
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
      }))))));
}

/* ---------- seeded booster ---------- */

const usd = (n) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const chance = (p) => (p ? `${Number((p * 100).toFixed(1))}%` : '–');
const setOf = (code) => sets.find((s) => s.code === code);
const seededSets = (from) => (from ? [setOf(from)] : legalSets());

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
  const legal = legalSets();
  if (!legal.length) {
    return [h('section', { class: 'drop' }, h('h1', {}, 'No sets to draw from yet'),
      h('p', { class: 'muted' }, 'A seeded booster only uses the sets that are legal in your game.'),
      h('a', { href: '#options' }, 'Choose legal sets')), noPacksNote()];
  }
  if (state.seedFrom && !legal.some((s) => s.code === state.seedFrom)) state.seedFrom = '';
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
      noPoolNote('you could pull cards you already own'),
      h('div', { class: 'controls' },
        h('select', { id: 'seed-from', 'aria-label': 'Set to draw from', onchange: (e) => { state.seedFrom = e.target.value; render(); } },
          h('option', { value: '' }, 'Random sets'),
          legal.map((s) => h('option', { value: s.code, selected: s.code === state.seedFrom }, s.name))),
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
      h('p', { class: 'muted small' }, `Based on the cards you still need from ${state.seedFrom ? setOf(state.seedFrom).name : `your ${legal.length} legal set${legal.length === 1 ? '' : 's'}`}.`),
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
  // Any commander in the pool is listed, but "All available" only covers legal sets.
  const from = f.view === 'owned' ? sets : legalSets();
  if (!from.some((s) => s.code === f.set)) f.set = '';
  const set = (patch) => { Object.assign(f, patch); render(); };
  const all = listCommanders(from, imports(), owned());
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
  const noData = legalSets().filter((s) => !have[s.code]);
  const buying = new Set(toBuy().map((p) => p.key));
  let rank = 0;

  return [
    h('h1', {}, 'Commanders by popularity'),
    noPoolNote('this page can’t tell which commanders you own'),
    h('div', { class: 'stack' },
      h('div', { class: 'controls' },
        segmented('Which commanders', [['owned', 'Ones I own'], ['all', 'All available']], f.view, (view) => set({ view })),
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
          h('option', { value: '' }, 'All sets'), from.map((s) => h('option', { value: s.code, selected: s.code === f.set }, s.name))),
        h('div', { class: 'controls', role: 'group', 'aria-label': 'Colors', style: 'gap:8px' },
          Object.keys(COLOR_NAMES).map((c) => h('button', {
            type: 'button', id: `pip-${c}`, class: `pip ${c}`, title: COLOR_NAMES[c], 'aria-label': COLOR_NAMES[c], 'aria-pressed': String(f.colors.includes(c)),
            onclick: () => set({ colors: f.colors.includes(c) ? f.colors.filter((x) => x !== c) : [...f.colors, c] }),
          }, c))),
        f.colors.length > 0 && !f.mono && segmented('Color match', [['exact', 'Exactly these'], ['within', 'Within these']], f.colorMode, (colorMode) => set({ colorMode })),
        check('cmd-mono', 'Mono-color only', f.mono, (mono) => set({ mono })))),
    f.view === 'all' && !from.length && h('p', { class: 'note' }, 'This list comes from the sets that are legal in your game, and there are none yet. ', h('a', { href: '#options' }, 'Choose legal sets')),
    noData.length > 0 && h('p', { class: 'note small' }, `No EDHREC data yet for ${nameList(noData)}. `, h('a', { href: '#options' }, 'Add it')),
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

/* ---------- game options ---------- */

function dropZone(id, { text, button, multiple = false, accept, pick }) {
  const zone = h('div', { class: 'drop' },
    h('p', { class: 'muted' }, text),
    h('label', { class: 'file' }, button, h('input', { type: 'file', id, multiple, accept, onchange: (e) => pick([...e.target.files]) })));
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', (e) => { e.preventDefault(); zone.classList.remove('over'); pick([...e.dataTransfer.files]); });
  return zone;
}
const noticesFor = (where) => h('div', { class: 'stack', role: 'status' },
  notices.filter((n) => n.where === where).map((n) => h('p', { class: `note ${n.bad ? 'bad' : ''}` }, n.text)));

function poolSection(heading = h('h2', {}, 'My card pool')) {
  const { pool } = state;
  const unknown = (pool?.names ?? []).filter((n) => !known.has(cardKey(n)));
  const different = pool && `${pool.names.length.toLocaleString()} different card${pool.names.length === 1 ? '' : 's'}`;
  return h('section', { class: 'stack' }, heading,
    pool
      ? h('p', { class: 'num' }, `${pool.count ? `${pool.count.toLocaleString()} card${pool.count === 1 ? '' : 's'} (${different})` : different}, last imported ${day(pool.date)}.`)
      : h('p', { class: 'muted' }, 'Export your card pool from Moxfield, then import the file here. It stays in this browser and is never uploaded.'),
    unknown.length > 0 && h('details', {}, h('summary', {}, `${unknown.length} card${unknown.length === 1 ? '' : 's'} not found in the sets this site has data for`),
      h('p', { class: 'muted' }, unknown.join(' · '))),
    dropZone('pool-file', {
      text: 'Drop your Moxfield export here: a CSV, or a plain list with lines like “1 Card Name”.',
      button: pool ? 'Import a new file' : 'Choose a file',
      accept: '.csv,.txt',
      pick: importPool,
    }),
    noticesFor('pool'));
}

function setLegal(code, on) {
  // With no pool, unticking only takes back a tick. It mustn't rule the set out of a pool imported later.
  if (!on && !state.pool) delete state.legal[code]; else state.legal[code] = on;
  render();
}

const BATCH = 25;
const PRERELEASE_LEAD = 7 * 86_400_000;
let setsShown = BATCH;
function legalSection(heading = h('h2', {}, 'Legal sets')) {
  const have = imports();
  const latest = today(new Date(Date.now() + PRERELEASE_LEAD));
  const list = allSets.filter((s) => s.released <= latest || isLegal(s));
  const legal = list.filter(isLegal);
  return h('section', { class: 'stack' }, heading,
    h('p', { class: 'muted' }, `The sets you can use in your game of Sealed Commander. ${state.pool
      ? 'Sets in your card pool are ticked for you. Anything you change here stays that way when you import a new pool.'
      : 'If you import a card pool later, its sets are added to the ones you tick here.'}`),
    h('p', { role: 'status' }, legal.length ? `${legal.length} legal: ${nameList(legal)}.` : 'No sets are legal yet. Tick the ones you’re playing with.'),
    h('table', { class: 'data num' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Set'), h('th', { class: 'opt' }, 'Released'), h('th', {}, 'EDHREC data'), h('th', {}, 'Legal'))),
      h('tbody', {}, list.slice(0, setsShown).map((s) => {
        const im = have[s.code];
        return h('tr', {}, h('td', {}, h('img', { class: 'set-icon', src: s.icon, alt: '', loading: 'lazy' }), s.name), h('td', { class: 'opt muted' }, day(s.released)),
          h('td', {}, im ? [day(im.date), h('span', { class: 'tag' }, state.imports[s.code] ? 'This browser only' : 'Shared')] : h('span', { class: 'muted' }, 'None')),
          h('td', {}, h('input', { type: 'checkbox', id: `legal-${s.code}`, 'aria-label': `${s.name} is legal`, checked: isLegal(s), onchange: (e) => setLegal(s.code, e.target.checked) })));
      }))),
    h('div', { class: 'controls' },
      list.length > setsShown && h('button', { type: 'button', id: 'sets-more', onclick: () => { setsShown += BATCH; render(); } }, 'Show more'),
      h('span', { class: 'muted small num' }, `Showing ${Math.min(setsShown, list.length)} of ${list.length} sets`),
      Object.keys(state.legal).length > 0 && h('button', { type: 'button', id: 'sets-reset', onclick: () => { state.legal = {}; render(); } }, 'Undo my changes')),
    noPacksNote());
}

function edhrecSection() {
  const unshared = sets.filter((s) => state.imports[s.code]);
  const github = (text) => h('a', { href: SHARE_URL, target: '_blank', rel: 'noopener' }, text);
  return h('section', { class: 'stack' }, h('h2', {}, 'EDHREC data'),
    h('p', { class: 'muted' }, 'Commander rankings use deck counts from EDHREC. Other people may have already added some, but it may be out of date. You can add your own set exports here. They stay in this browser unless you ', github('push them to GitHub'), ', which needs edit access to the project.'),
    dropZone('edhrec-files', {
      text: 'Drop EDHREC set exports here, several at once if you like.',
      button: 'Choose files',
      multiple: true,
      accept: '.csv',
      pick: importEdhrec,
    }),
    noticesFor('edhrec'),
    unshared.length > 0 && h('p', { class: 'note' }, `Only this browser has your EDHREC data for ${nameList(unshared)}. To share it with everyone, `, github('upload the same files to GitHub'), '. The site updates in about a minute.'));
}

function optionsPage() {
  return [
    poolSection(),
    legalSection(),
    edhrecSection(),
    h('p', {}, h('button', {
      type: 'button',
      onclick: () => {
        if (!confirm('Remove your pool, legal sets, To buy list, imported EDHREC data and settings from this browser?')) return;
        Object.assign(state, structuredClone(BLANK));
        notices = [{ where: 'pool', text: 'Your data was removed from this browser.' }];
        goToStep();
      },
    }, 'Remove my data')),
  ];
}

const UNSAVED = "This browser wouldn't save your data, so it will be gone when you close the page.";

async function importPool([file, ...extra]) {
  if (!file) return;
  notices = [];
  const say = (text, bad = false) => notices.push({ where: 'pool', text, bad });
  try {
    if (extra.length) throw new Error('Import one card pool file at a time.');
    const text = await file.text();
    if (isEdhrecCsv(text)) throw new Error('This is an EDHREC export, not a card pool. Add it under EDHREC data in Game options.');
    const { cards, count } = parsePool(text);
    if (!cards.length) throw new Error('No cards found. Use a Moxfield CSV or a list with lines like "1 Card Name".');
    if (!state.pool) state.cmd.view = BLANK.cmd.view; // there are owned commanders to show now
    state.pool = { names: cards.map((c) => c.name), count, date: today() };
    state.poolSets = setsInPool(cards, sets, allSets);
    say(`Imported ${count.toLocaleString()} card${count === 1 ? '' : 's'}.`);
    const inPool = new Set(state.pool.names.map(cardKey));
    const bought = toBuy().filter((p) => inPool.has(p.key));
    for (const p of bought) p.done = true;
    if (bought.length) say(`Now in your pool, so off your To buy list: ${bought.map((p) => p.name).join(', ')}.`);
    if (!save()) say(UNSAVED, true);
    replacing = false;
    if (state.confirmed) render(); else goToStep();
  } catch (e) {
    say(`${file.name} wasn't imported. ${e.message}`, true);
    render();
  }
}

async function importEdhrec(files) {
  notices = [];
  const say = (text, bad = false) => notices.push({ where: 'edhrec', text, bad });
  for (const file of files) {
    try {
      const text = await file.text();
      if (!isEdhrecCsv(text)) throw new Error('It isn\'t an EDHREC set export, which has "Name" and "Decks" columns.');
      const r = parseEdhrec(text, sets, file.name, file.lastModified);
      const { name } = setOf(r.set);
      if (shared[r.set]?.date >= r.date) {
        say(`${name}: the shared EDHREC data is already this recent (${day(shared[r.set].date)}), so nothing changed.`);
      } else {
        state.imports[r.set] = r;
        say(`${name}: EDHREC data for ${Object.keys(r.counts).length} commanders, dated ${day(r.date)}.`);
      }
    } catch (e) {
      say(`${file.name} wasn't imported. ${e.message}`, true);
    }
  }
  if (!save()) say(UNSAVED, true);
  render();
}

/* ---------- home ---------- */

// The words are in index.html. This page is open to visitors who haven't set up a pool.
function homePage() {
  return [
    document.getElementById('home').content.cloneNode(true),
    (needsSetup() || !state.pool) && h('p', {}, h('a', { class: 'button', href: needsSetup() ? '#commanders' : '#options' },
      needsSetup() && (state.pool || state.skipped) ? 'Finish setting up' : 'Import your card pool')),
  ];
}

/* ---------- setup ---------- */

// Shown in place of every page but home until legal sets are confirmed. The pool can be skipped and imported later.
let replacing = false; // back on step 1 to choose a file
const needsSetup = () => !state.confirmed;

function goToStep() {
  render();
  page.focus({ preventScroll: true });
  scrollTo(0, 0);
}

function skipPool() {
  state.skipped = true;
  state.cmd.view = 'all'; // there are no owned commanders to show
  replacing = false;
  notices = [];
  goToStep();
}

function setupPage() {
  const heading = (step, text) => h('div', {}, h('p', { class: 'muted' }, `Step ${step} of 2`), h('h1', {}, text));
  if (replacing || !(state.pool || state.skipped)) {
    return [
      poolSection(heading(1, 'Import your card pool')),
      state.pool
        ? h('p', {}, h('button', { type: 'button', onclick: () => { replacing = false; notices = []; goToStep(); } }, 'Keep the pool I imported'))
        : h('div', { class: 'controls' },
          h('button', { type: 'button', id: 'setup-skip', onclick: skipPool }, 'Skip for now'),
          h('span', { class: 'muted small' }, 'You can import your pool later in Game options.')),
    ];
  }
  return [
    noticesFor('pool'),
    legalSection(heading(2, 'Confirm your legal sets')),
    h('div', { class: 'controls' },
      h('button', { type: 'button', id: 'setup-confirm', class: 'primary', onclick: () => { state.confirmed = true; notices = []; goToStep(); } }, 'Confirm legal sets'),
      h('button', { type: 'button', id: 'setup-back', onclick: () => { replacing = true; notices = []; goToStep(); } }, state.pool ? 'Import a different file' : 'Import a card pool'),
      h('span', { class: 'muted small' }, 'You can change these later in Game options.')),
  ];
}

/* ---------- start ---------- */

const PAGES = { home: homePage, packs: packsPage, seeded: seededPage, commanders: commandersPage, options: optionsPage };
const page = document.getElementById('page');

function render() {
  save();
  const hash = location.hash.slice(1).replace(/^data$/, 'options'); // its old address
  const name = hash in PAGES ? hash : 'home';
  const setup = needsSetup() && name !== 'home';
  document.querySelector('nav').hidden = needsSetup();
  for (const a of document.querySelectorAll('.top a')) {
    if (a.hash === `#${name}`) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  // Redrawing replaces the control in use, so put focus and the text cursor back.
  const active = document.activeElement?.id;
  const cursor = active === 'cmd-search' ? document.activeElement.selectionStart : null;
  page.replaceChildren(...(setup ? setupPage() : PAGES[name]()).filter(Boolean));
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
  allSets = data.allSets;
  try {
    const r = await fetch('data/edhrec.json');
    if (r.ok) shared = await r.json();
  } catch { /* popularity shows as missing; everything else still works */ }
  for (const code of Object.keys(state.imports)) if (shared[code]?.date >= state.imports[code].date) delete state.imports[code];
  if (oldEntered) {
    state.poolSets = setsInPool(state.pool.names.map((name) => ({ name, codes: [] })), sets, allSets);
    for (const s of sets) if (oldEntered[s.code] !== isLegal(s)) state.legal[s.code] = Boolean(oldEntered[s.code]);
  }
  known = new Set([...BASICS,
    ...sets.flatMap((s) => [...s.cards.map((c) => c.name), ...s.commanders.map((c) => c.name), ...s.otherCards])].map(cardKey));
  document.getElementById('built').textContent = `Card and pack data updated ${day(data.built)}.`;
  render();
} catch (e) {
  page.replaceChildren(h('p', { class: 'note bad' }, `The card data didn't load (${e.message}). Refresh the page to try again.`));
}
