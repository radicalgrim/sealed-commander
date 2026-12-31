// Builds site/data/sets.json from MTGJSON: play booster odds, cards and commanders for each set.
//   node scripts/build-data.mjs            download everything fresh
//   node scripts/build-data.mjs --cached   reuse files already in .cache/
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { cardKey, frontName } from '../site/js/core.js';

const at = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const cached = process.argv.includes('--cached');
const RARITY_ORDER = ['common', 'uncommon', 'rare', 'mythic'];

const files = new Map();
function mtgjson(code) {
  if (!files.has(code)) files.set(code, load(code));
  return files.get(code);
}
async function load(code) {
  const path = at(`.cache/${code}.json`);
  if (cached) {
    try { return JSON.parse(await readFile(path, 'utf8')).data; } catch { /* not cached yet */ }
  }
  const res = await fetch(`https://mtgjson.com/api/v5/${code}.json`, { headers: { 'User-Agent': 'sealed-commander-hobby-site' } });
  if (!res.ok) throw new Error(`MTGJSON ${code}: HTTP ${res.status}`);
  const text = await res.text();
  await writeFile(path, text);
  return JSON.parse(text).data;
}

const isBasic = (c) => c.supertypes?.includes('Basic');
const isFront = (c) => !c.side || c.side === 'a';
const rarityOf = (c) => (RARITY_ORDER.includes(c.rarity) ? c.rarity : 'mythic');

await mkdir(at('.cache'), { recursive: true });
const config = JSON.parse(await readFile(at('sets.config.json'), 'utf8'));
// These sets keep one catch-all date while adding cards for years, so they can't date a card.
const ROLLING_SETS = new Set(['SLD', 'SLP', 'SLC', 'SPG', 'PLST']);
const setList = await mtgjson('SetList');
const releaseDates = new Map(setList
  .filter((s) => !ROLLING_SETS.has(s.code) && !['promo', 'memorabilia', 'token'].includes(s.type))
  .map((s) => [s.code, s.releaseDate]));

// Every paper set, newest first, for choosing legal sets. Companion sets (Commander decks, bonus
// sheets, promos) are folded into their main set, except the ones sold as boosters of their own.
function listAllSets() {
  const NOT_SETS = new Set(['promo', 'memorabilia', 'token', 'masterpiece', 'alchemy', 'vanguard', 'treasure_chest', 'minigame']);
  const OWN_BOOSTERS = new Set(['J25', 'CLU']);
  const byCode = new Map(setList.map((s) => [s.code, s]));
  const mainOf = (s) => {
    while (!OWN_BOOSTERS.has(s.code) && byCode.has(s.parentCode)) s = byCode.get(s.parentCode);
    return s;
  };
  const also = new Map();
  for (const s of setList) {
    const main = mainOf(s);
    if (main !== s && !['memorabilia', 'token'].includes(s.type)) also.set(main.code, [...(also.get(main.code) ?? []), s.code]);
  }
  return setList
    .filter((s) => mainOf(s) === s && !NOT_SETS.has(s.type) && !s.isOnlineOnly && !ROLLING_SETS.has(s.code))
    .sort((a, b) => b.releaseDate.localeCompare(a.releaseDate) || a.name.localeCompare(b.name))
    .map((s) => ({ code: s.code, name: s.name, released: s.releaseDate, icon: iconOf(s), also: also.get(s.code) ?? [] }));
}

const iconOf = (s) => `https://svgs.scryfall.io/sets/${(s.keyruneCode ?? s.code).toLowerCase()}.svg`;

function commanderEntry(c, setReleased) {
  // Popularity builds from a card's first printing, not from this reprint.
  const dates = (c.printings ?? []).map((p) => releaseDates.get(p)).filter(Boolean);
  return {
    name: frontName(c.name),
    colors: c.colorIdentity.join(''),
    rarity: rarityOf(c),
    released: [...dates, setReleased].sort()[0],
    img: c.identifiers?.scryfallId ?? null,
  };
}

const sets = [];
for (const { code, related } of config.sets) {
  const main = await mtgjson(code);
  const boosterTypes = config.boosterTypes.filter((t) => main.booster?.[t]);
  if (!boosterTypes.length) throw new Error(`${code}: MTGJSON has no ${config.boosterTypes.join('/')} booster data`);

  const sources = new Set([code]);
  for (const t of boosterTypes) for (const s of main.booster[t].sourceSetCodes ?? []) sources.add(s);
  const byUuid = new Map();
  for (const s of sources) for (const c of (await mtgjson(s)).cards) byUuid.set(c.uuid, { ...c, from: s });

  const mainPrinting = new Map();
  for (const c of main.cards) {
    const k = cardKey(c.name);
    if (isFront(c) && !mainPrinting.has(k)) mainPrinting.set(k, c);
  }

  const cards = [];
  const index = new Map();
  const commanders = new Map();
  const cardIndex = (c) => {
    const k = cardKey(c.name);
    if (!index.has(k)) {
      const shown = mainPrinting.get(k) ?? c;
      index.set(k, cards.length);
      cards.push({ name: frontName(c.name), rarity: rarityOf(shown), bonus: !mainPrinting.has(k) });
      if (shown.leadershipSkills?.commander) {
        commanders.set(k, { ...commanderEntry(shown, main.releaseDate), pullable: true });
      }
    }
    return index.get(k);
  };

  const boosters = {};
  for (const type of boosterTypes) {
    const src = main.booster[type];
    const names = Object.keys(src.sheets);
    const sheets = names.map((n) => {
      const weights = new Map();
      let total = 0;
      let slots = 0;
      for (const [uuid, w] of Object.entries(src.sheets[n].cards)) {
        total += w;
        slots += 1;
        const c = byUuid.get(uuid);
        if (!c) throw new Error(`${code} ${type}/${n}: unknown card ${uuid}`);
        if (isBasic(c)) continue;
        const i = cardIndex(c);
        weights.set(i, (weights.get(i) ?? 0) + w);
      }
      return { total, slots, cards: [...weights] };
    });
    boosters[type] = {
      sheets,
      configs: src.boosters.map((b) => [b.weight, Object.entries(b.contents).map(([n, k]) => [names.indexOf(n), k])]),
    };
  }

  const otherCards = new Set();
  for (const p of related) {
    const pre = await mtgjson(p);
    for (const c of pre.cards) {
      if (!isFront(c)) continue;
      const k = cardKey(c.name);
      if (!c.leadershipSkills?.commander) otherCards.add(frontName(c.name));
      else if (!commanders.has(k)) commanders.set(k, { ...commanderEntry(c, pre.releaseDate), pullable: false });
    }
  }

  sets.push({
    code, name: main.name, released: main.releaseDate,
    icon: iconOf(main),
    // Scryfall codes for everything above, so searches can be limited to these cards.
    codes: [...sources, ...related].map((c) => c.toLowerCase()),
    cards, boosters, commanders: [...commanders.values()], otherCards: [...otherCards],
  });
  console.log(`${code} ${main.name}: ${cards.length} cards, ${commanders.size} commanders (${[...commanders.values()].filter((c) => c.pullable).length} in boosters)`);
}

const out = JSON.stringify({ built: new Date().toISOString().slice(0, 10), sets, allSets: listAllSets() });
await writeFile(at('site/data/sets.json'), out);
console.log(`Wrote site/data/sets.json (${Math.round(out.length / 1024)} KB)`);
