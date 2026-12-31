// Pure logic, shared by the site, the data builder and the tests.

export const RARITIES = ['common', 'uncommon', 'rare', 'mythic'];
const DAY = 86_400_000;

/* ---------- card names ---------- */

// Two-part cards go by their front name, which is how Moxfield and EDHREC list them.
export const frontName = (name) => name.split(' // ')[0].trim();

export const cardKey = (name) =>
  frontName(name).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’‘]/g, "'").toLowerCase();

/* ---------- file imports ---------- */

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

const headerOf = (rows) => (rows[0] ?? []).map((h) => h.trim().toLowerCase());

export function isEdhrecCsv(text) {
  const h = headerOf(parseCsv(text.slice(0, 500)));
  return h.includes('name') && h.includes('decks');
}

// Accepts a Moxfield collection CSV or a plain "1 Card Name" list. Returns each different card with
// the set codes listed for it, and how many cards there are in all.
export function parsePool(text) {
  const rows = parseCsv(text.slice(0, 2000));
  const header = headerOf(rows);
  const cards = new Map();
  let count = 0;
  const add = (name, copies, code) => {
    if (!name) return;
    const k = cardKey(name);
    if (!cards.has(k)) cards.set(k, { name: frontName(name), codes: [] });
    const { codes } = cards.get(k);
    code = code?.trim().toUpperCase();
    if (code && !codes.includes(code)) codes.push(code);
    count += copies;
  };

  if (header.length > 1 && header.includes('name')) {
    const nameCol = header.indexOf('name');
    const countCol = header.findIndex((h) => h === 'count' || h === 'quantity');
    const setCol = header.findIndex((h) => h === 'edition' || h === 'set code');
    for (const r of parseCsv(text).slice(1)) {
      if (countCol >= 0 && Number(r[countCol]) === 0) continue;
      add(r[nameCol]?.trim(), Number(r[countCol]) || 1, r[setCol]);
    }
  } else {
    for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
      // "1 Name", "1x Name", "1 Name (SET) 123 *F*"
      const m = line.trim().match(/^(\d+)x?\s+(.+?)(?:\s+\(([A-Za-z0-9]{2,6})\)(?:\s+\S+)?(?:\s+\*\w+\*)*)?$/);
      if (m && Number(m[1]) > 0) add(m[2], Number(m[1]), m[3]);
    }
  }
  return { cards: [...cards.values()], count };
}

export const BASICS = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Wastes',
  ...['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Wastes'].map((n) => `Snow-Covered ${n}`)];
const basicKeys = new Set(BASICS.map(cardKey));

// Which sets a pool comes from. A set counts if any card is listed under it or one of its companion
// sets. Basic lands don't count, since people add those from anywhere. Cards with no usable set code
// are matched by name, and need 10% of a set because reprints put a few cards in many sets.
export function setsInPool(cards, sets, allSets) {
  const mainCode = new Map(allSets.flatMap((s) => [s.code, ...s.also].map((c) => [c, s.code])));
  const found = new Set();
  const unplaced = new Set();
  for (const { name, codes } of cards) {
    const k = cardKey(name);
    if (basicKeys.has(k)) continue;
    const mains = codes.map((c) => mainCode.get(c)).filter(Boolean);
    for (const c of mains) found.add(c);
    if (!mains.length) unplaced.add(k);
  }
  for (const s of sets) {
    const { owned, total } = analyzeSet(s, unplaced);
    if (owned / total >= 0.1) found.add(s.code);
  }
  return [...found];
}

// EDHREC's set export has no section markers: commanders come first (decks led), then every card
// in the set again (decks that include it). The commander part ends at the first repeated name or
// the first card that can't be a commander.
export function parseEdhrec(text, sets, fileName = '', fallbackDate = new Date()) {
  const rows = parseCsv(text);
  const header = headerOf(rows);
  const nameCol = header.indexOf('name');
  const deckCol = header.indexOf('decks');
  if (nameCol < 0 || deckCol < 0) throw new Error('This file has no "Name" and "Decks" columns.');

  const commanderSets = new Map();
  const otherCards = new Set();
  for (const s of sets) {
    for (const c of s.commanders) {
      const k = cardKey(c.name);
      commanderSets.set(k, [...(commanderSets.get(k) ?? []), s.code]);
    }
  }
  for (const s of sets) {
    for (const n of [...s.cards.map((c) => c.name), ...s.otherCards]) {
      if (!commanderSets.has(cardKey(n))) otherCards.add(cardKey(n));
    }
  }

  const counts = {};
  const seen = new Set();
  const votes = {};
  for (const r of rows.slice(1)) {
    const k = cardKey(r[nameCol] ?? '');
    if (seen.has(k) || otherCards.has(k)) break;
    seen.add(k);
    if (!commanderSets.has(k)) continue;
    const decks = Number(String(r[deckCol]).replace(/,/g, ''));
    if (!Number.isFinite(decks)) continue;
    counts[k] = decks;
    for (const code of commanderSets.get(k)) votes[code] = (votes[code] ?? 0) + 1;
  }
  const set = Object.entries(votes).sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!set) throw new Error('No commanders from your sets were found in this file.');
  const date = fileName.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? new Date(fallbackDate).toISOString().slice(0, 10);
  return { set, date, counts };
}

// The newest import for each set. Later lists win ties.
export function newestImports(...lists) {
  const best = {};
  for (const i of lists.flat()) if (!best[i.set] || i.date >= best[i.set].date) best[i.set] = i;
  return best;
}

/* ---------- prize pack odds ---------- */

// Chance that `k` draws without replacement from a sheet include each card.
function drawChances(sheet, k) {
  if (k === 1) return sheet.cards.map(([i, w]) => [i, w / sheet.total]);
  if (k >= sheet.slots) return sheet.cards.map(([i]) => [i, 1]);
  // Exact when a sheet's cards are equally weighted; within a rounding error for the two sets
  // whose uncommon sheets aren't (see the simulation test).
  return sheet.cards.map(([i, w]) => [i, Math.min(1, (k * w) / sheet.total)]);
}

// Chance that `k` draws from a sheet miss every card in `wanted`.
function missChance(sheet, k, wanted) {
  let hit = 0;
  for (const [i, w] of sheet.cards) if (wanted(i)) hit += w;
  if (!hit) return 1;
  if (k >= sheet.slots) return 0;
  const share = hit / sheet.total;
  const hits = share * sheet.slots;
  let miss = 1;
  for (let d = 0; d < k; d++) miss *= Math.max(0, (sheet.slots - hits - d) / (sheet.slots - d));
  return miss;
}

// Chance that each card appears at least once in one pack.
export function packChances(booster, cardCount) {
  const total = booster.configs.reduce((a, [w]) => a + w, 0);
  const chances = new Float64Array(cardCount);
  const cache = new Map();
  for (const [weight, contents] of booster.configs) {
    const miss = new Map();
    for (const [s, k] of contents) {
      const id = `${s}:${k}`;
      if (!cache.has(id)) cache.set(id, drawChances(booster.sheets[s], k));
      for (const [i, p] of cache.get(id)) miss.set(i, (miss.get(i) ?? 1) * (1 - p));
    }
    for (const [i, m] of miss) chances[i] += (weight / total) * (1 - m);
  }
  return chances;
}

export function analyzeSet(set, ownedKeys, type = 'play') {
  const booster = set.boosters[type];
  const chances = packChances(booster, set.cards.length);
  const missing = set.cards.map((c) => !ownedKeys.has(cardKey(c.name)));
  const newByGroup = Object.fromEntries([...RARITIES, 'bonus'].map((r) => [r, 0])); // as `progress`
  const progress = Object.fromEntries([...RARITIES, 'bonus'].map((r) => [r, { owned: 0, total: 0 }]));

  set.cards.forEach((c, i) => {
    if (!chances[i]) return;
    const group = c.bonus ? 'bonus' : c.rarity;
    const p = progress[group];
    p.total += 1;
    if (!missing[i]) { p.owned += 1; return; }
    newByGroup[group] += chances[i];
  });

  const wanted = (i) => missing[i] && chances[i] > 0 && (set.cards[i].rarity === 'rare' || set.cards[i].rarity === 'mythic');
  const total = booster.configs.reduce((a, [w]) => a + w, 0);
  let noRare = 0;
  const cache = new Map();
  for (const [w, contents] of booster.configs) {
    let miss = 1;
    for (const [s, k] of contents) {
      const id = `${s}:${k}`;
      if (!cache.has(id)) cache.set(id, missChance(booster.sheets[s], k, wanted));
      miss *= cache.get(id);
    }
    noRare += (w / total) * miss;
  }

  return {
    newCards: Object.values(newByGroup).reduce((a, n) => a + n, 0),
    rareChance: noRare > 1 - 1e-9 ? 0 : 1 - noRare,
    newByGroup,
    progress,
    owned: Object.values(progress).reduce((a, p) => a + p.owned, 0),
    total: Object.values(progress).reduce((a, p) => a + p.total, 0),
  };
}

/* ---------- seeded booster ---------- */

export const SEEDED_SLOTS = [
  { base: 'common', odds: { common: 0.95, uncommon: 0.04, rare: 0.009, mythic: 0.001 } },
  { base: 'uncommon', odds: { uncommon: 0.9, rare: 0.09, mythic: 0.01 } },
  { base: 'rare', odds: { rare: 0.85, mythic: 0.15 } },
];
export const REROLL_OVER = 5; // dollars

// Every card still needed from these sets, by rarity. Cards are weighted by their chance of being
// in a play booster, so bonus cards turn up about as often as they do in real packs.
export function seededPool(sets, ownedKeys) {
  const pool = Object.fromEntries(RARITIES.map((r) => [r, []]));
  for (const s of sets) {
    const chances = packChances(s.boosters.play, s.cards.length);
    s.cards.forEach((c, i) => {
      const key = cardKey(c.name);
      if (!chances[i] || ownedKeys.has(key)) return;
      pool[c.rarity].push({ key, name: c.name, rarity: c.rarity, bonus: c.bonus, set: s.code, weight: chances[i] });
    });
  }
  return pool;
}

function pickWeighted(items, weightOf, rand) {
  let x = rand() * items.reduce((a, i) => a + weightOf(i), 0);
  return items.find((i) => (x -= weightOf(i)) < 0) ?? items.at(-1);
}

// A slot whose rolled rarity is used up falls back to its usual rarity. If that's used up too, it's
// a miss (null).
export function rollSlot(slot, pool, exclude = new Set(), rand = Math.random) {
  const [rolled] = pickWeighted(Object.entries(slot.odds), (o) => o[1], rand);
  for (const rarity of [rolled, slot.base]) {
    const cards = pool[rarity].filter((c) => !exclude.has(c.key));
    if (cards.length) return pickWeighted(cards, (c) => c.weight, rand);
  }
  return null;
}

export function openSeeded(pool, rand = Math.random) {
  const taken = new Set();
  return SEEDED_SLOTS.map((slot) => {
    const card = rollSlot(slot, pool, taken, rand);
    if (card) taken.add(card.key);
    return card;
  });
}

// What each slot can give from this pool, counting fallbacks and misses.
export function seededOdds(pool) {
  const slots = SEEDED_SLOTS.map(({ base, odds }) => {
    const chances = Object.fromEntries(RARITIES.map((r) => [r, 0]));
    for (const [rolled, p] of Object.entries(odds)) {
      const got = [rolled, base].find((r) => pool[r].length);
      if (got) chances[got] += p;
    }
    return { base, chances, fill: RARITIES.reduce((a, r) => a + chances[r], 0) };
  });
  return {
    slots,
    newCards: slots.reduce((a, s) => a + s.fill, 0),
    rareChance: 1 - slots.reduce((a, s) => a * (1 - s.chances.rare - s.chances.mythic), 1),
  };
}

/* ---------- commander ranking ---------- */

// The Google Sheet dates each set from prerelease day, a week before release.
const PRERELEASE_LEAD_DAYS = 7;
export const ageInDays = (released, asOf) =>
  Math.max(0, (Date.parse(asOf) - Date.parse(released)) / DAY + PRERELEASE_LEAD_DAYS);

export const popularity = {
  // From the Google Sheet: up to 3.5x at prerelease, fading over about six months.
  recent: (decks, age) => decks * (1 + 2.5 * Math.exp(-age / 60)),
  decks: (decks) => decks,
};

// `colors` is a commander's identity ("" for colorless); `picked` is a list from W U B R G C.
// "exact" wants those colors and no others; "within" wants anything playable inside them.
// Mono-color lists every single-color commander among the picked colors.
export function matchesColors(colors, picked, mode, mono) {
  if (mono && colors.length !== 1) return false;
  if (!picked.length) return true;
  if (!colors) return picked.includes('C') && (mode === 'within' || picked.length === 1);
  const wanted = picked.filter((c) => c !== 'C');
  return [...colors].every((c) => wanted.includes(c)) && (mono || mode === 'within' || colors.length === wanted.length);
}

// One entry per commander across all sets, with its newest imported deck count.
export function listCommanders(sets, imports, ownedKeys) {
  const all = new Map();
  for (const s of sets) {
    for (const c of s.commanders) {
      const k = cardKey(c.name);
      const e = all.get(k);
      if (!e) all.set(k, { ...c, key: k, sets: [s.code] });
      else { e.sets.push(s.code); e.pullable ||= c.pullable; }
    }
  }
  const newestFirst = Object.values(imports).sort((a, b) => b.date.localeCompare(a.date));
  return [...all.values()].map((c) => {
    const src = newestFirst.find((i) => c.key in i.counts);
    const decks = src ? src.counts[c.key] : null;
    const scores = {};
    if (src) for (const [n, f] of Object.entries(popularity)) scores[n] = f(decks, ageInDays(c.released, src.date));
    return { ...c, owned: ownedKeys.has(c.key), decks, asOf: src?.date ?? null, scores };
  });
}
