import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  SEEDED_SLOTS, analyzeSet, cardKey, listCommanders, matchesColors, newestImports, openSeeded, packChances, parseEdhrec, parsePool, popularity, rollSlot,
  seededOdds, seededPool, setsInPool,
} from '../site/js/core.js';

const { sets, allSets } = JSON.parse(readFileSync(new URL('../site/data/sets.json', import.meta.url)));
const poolNames = (text) => parsePool(text).cards.map((c) => c.name);
const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b} (±${tol})`);

test('card names match across accents and two-part cards', () => {
  assert.equal(cardKey('Óin the Brave'), cardKey('Oin the Brave'));
  assert.equal(cardKey('Diviner of Victory // Unwind History'), cardKey('Diviner of Victory'));
});

test('pool: plain list, with and without set details', () => {
  assert.deepEqual(poolNames('1 Borg Cube\r\n2x Forest\n1 Sear (ECL) 154 *F*\n\nSideboard\n0 Nope'), ['Borg Cube', 'Forest', 'Sear']);
  assert.deepEqual(poolNames('1 Dr. Leonard "Bones" McCoy\n1 Smaug, the Great Calamity'), ['Dr. Leonard "Bones" McCoy', 'Smaug, the Great Calamity']);
});

test('pool: Moxfield collection CSV', () => {
  const csv = '"Count","Tradelist Count","Name","Edition"\n"1","0","Smaug, the Great Calamity","hob"\n"0","0","Unowned","hob"\n"2","0","Sear","ecl"';
  assert.deepEqual(parsePool(csv), { cards: [{ name: 'Smaug, the Great Calamity', codes: ['HOB'] }, { name: 'Sear', codes: ['ECL'] }], count: 3 });
});

test('the set list covers every set with pack data, newest first', () => {
  const codes = allSets.map((s) => s.code);
  assert.ok(sets.every((s) => codes.includes(s.code)));
  assert.ok(allSets.length > 200);
  assert.ok(allSets.every((s, i) => !i || s.released <= allSets[i - 1].released));
});

test('legal sets come from listed editions, ignoring basics and rolling sets', () => {
  const found = (text) => setsInPool(parsePool(text).cards, sets, allSets).sort();
  assert.deepEqual(found('1 Sear (ECL) 154\n1 Some Precon Card (BLC) 1\n1 Old Card (MKM) 2'), ['BLB', 'ECL', 'MKM']);
  assert.deepEqual(found('9 Forest (DSK) 1\n1 Guest (SPG) 3'), []);
});

test('legal sets fall back to card names when no editions are listed', () => {
  const [blb] = sets;
  const found = (n) => setsInPool(blb.cards.slice(0, n).map((c) => ({ name: c.name, codes: [] })), sets, allSets);
  assert.deepEqual(found(blb.cards.length), ['BLB']);
  assert.deepEqual(found(3), []);
});

test('EDHREC: uses commander counts, not "in the 99" counts', () => {
  const csv = '"Name","Decks"\n"Seven of Nine","1,073"\n"The Borg Queen","5,915"\n"Borg Cube","7,409"\n"The Borg Queen","4,992"\n"Seven of Nine","1,515"';
  const r = parseEdhrec(csv, sets, '2026-12-28-star-trek.csv');
  assert.equal(r.set, 'TRK');
  assert.equal(r.date, '2026-12-28');
  assert.deepEqual(r.counts, { 'seven of nine': 1073, 'the borg queen': 5915 });
  assert.throws(() => parseEdhrec('"A","B"\n"x","1"', sets));
});

test('recency matches the Google Sheet formula', () => {
  near(popularity.recent(17226, 63), 32296.07, 0.01);
  near(popularity.recent(100, 0), 350, 1e-9);
});

test('a complete collection gains nothing; an empty one gains the most', () => {
  for (const set of sets) {
    const all = new Set(set.cards.map((c) => cardKey(c.name)));
    assert.equal(analyzeSet(set, all).newCards, 0);
    assert.equal(analyzeSet(set, all).rareChance, 0);
    const none = analyzeSet(set, new Set());
    assert.ok(none.newCards > 11 && none.newCards < 14.1);
    assert.ok(packChances(set.boosters.play, set.cards.length).every((p) => p > 0 && p <= 1));
  }
});

test('commander list uses the newest import and drops nothing without data', () => {
  const imports = {
    A: { set: 'TRK', date: '2026-12-01', counts: { 'seven of nine': 5 } },
    B: { set: 'TRK', date: '2026-12-28', counts: { 'seven of nine': 9 } },
  };
  const list = listCommanders(sets, imports, new Set(['seven of nine']));
  const seven = list.find((c) => c.key === 'seven of nine');
  assert.deepEqual([seven.decks, seven.owned, seven.pullable], [9, true, true]);
  assert.ok(list.some((c) => c.decks === null));
});

test('release dates ignore catch-all promo dates', () => {
  const dates = new Map(sets.flatMap((s) => s.commanders.map((c) => [c.name, c.released])));
  assert.equal(dates.get('Nyota Uhura, Communications'), '2026-11-13');
  assert.equal(dates.get('Bilbo, Luckwearer'), '2026-08-14');
});

test('color matching: exact, within and mono-color', () => {
  const hits = (picked, mode, mono = false) => ['', 'W', 'G', 'GW', 'GUW', 'BGUW'].filter((c) => matchesColors(c, picked, mode, mono));
  assert.deepEqual(hits(['W', 'U', 'G'], 'exact'), ['GUW']);
  assert.deepEqual(hits(['W', 'U', 'G'], 'within'), ['W', 'G', 'GW', 'GUW']);
  assert.deepEqual(hits(['C'], 'exact'), ['']);
  assert.deepEqual(hits(['C', 'W'], 'exact'), ['W']);
  assert.deepEqual(hits(['C', 'W'], 'within'), ['', 'W']);
  assert.deepEqual(hits(['W', 'U'], 'exact', true), ['W']);
  assert.deepEqual(hits([], 'exact', true), ['W', 'G']);
  assert.equal(hits([], 'exact').length, 6);
});

test('newest EDHREC data wins, and local data wins ties', () => {
  const i = (date, from) => ({ set: 'TRK', date, from });
  assert.equal(newestImports([i('2026-12-28', 'shared')], [i('2026-12-01', 'local')]).TRK.from, 'shared');
  assert.equal(newestImports([i('2026-12-28', 'shared')], [i('2026-12-28', 'local')]).TRK.from, 'local');
});

const bySet = (code) => sets.filter((s) => s.code === code);
const keysOf = (set, want) => new Set(set.cards.filter(want).map((c) => cardKey(c.name)));

test('seeded booster: slot odds add up, and a fresh collection fills all three slots', () => {
  for (const { odds } of SEEDED_SLOTS) near(Object.values(odds).reduce((a, p) => a + p, 0), 1, 1e-9);
  const r = seededOdds(seededPool(sets, new Set()));
  near(r.newCards, 3, 1e-9);
  near(r.rareChance, 1, 1e-9);
});

test('seeded booster: gives three different cards that are not owned', () => {
  const owned = new Set(sets.flatMap((s) => s.cards.filter((_, i) => i % 2).map((c) => cardKey(c.name))));
  const pool = seededPool(sets, owned);
  for (let n = 0; n < 2000; n++) {
    const keys = openSeeded(pool).map((c) => c.key);
    assert.equal(new Set(keys).size, 3);
    assert.ok(keys.every((k) => !owned.has(k)));
  }
});

test('seeded booster: used-up rarities fall back or miss', () => {
  const [set] = bySet('BLB');
  const [common, , rare] = SEEDED_SLOTS;
  const roll = (slot, pool, first) => { let n = 0; return rollSlot(slot, pool, new Set(), () => (n++ ? 0.5 : first)); };

  const noCommons = seededPool([set], keysOf(set, (c) => c.rarity === 'common'));
  assert.equal(roll(common, noCommons, 0.5), null);
  assert.equal(roll(common, noCommons, 0.96).rarity, 'uncommon');
  near(seededOdds(noCommons).slots[0].fill, 0.05, 1e-9);

  const noMythics = seededPool([set], keysOf(set, (c) => c.rarity === 'mythic'));
  assert.equal(roll(rare, noMythics, 0.99).rarity, 'rare');

  const all = seededPool([set], keysOf(set, () => true));
  assert.deepEqual(openSeeded(all), [null, null, null]);
  assert.equal(seededOdds(all).newCards, 0);
});

test('seeded booster: a reroll never returns the card it replaces', () => {
  const [set] = bySet('HOB');
  const pool = seededPool([set], keysOf(set, (c) => c.rarity === 'mythic'));
  pool.rare = pool.rare.slice(0, 2);
  const [first, second] = pool.rare;
  for (let n = 0; n < 50; n++) assert.equal(rollSlot(SEEDED_SLOTS[2], pool, new Set([first.key])).key, second.key);
  assert.equal(rollSlot(SEEDED_SLOTS[2], pool, new Set([first.key, second.key])), null);
});

test('seeded booster: bonus cards keep their play booster share', () => {
  for (const set of sets) {
    const pool = seededPool([set], new Set());
    const chances = packChances(set.boosters.play, set.cards.length);
    for (const [rarity, cards] of Object.entries(pool)) {
      let bonus = 0;
      let all = 0;
      set.cards.forEach((c, i) => { if (c.rarity === rarity) { all += chances[i]; if (c.bonus) bonus += chances[i]; } });
      const N = 4000;
      let hits = 0;
      for (let n = 0; n < N; n++) if (rollSlot({ base: rarity, odds: { [rarity]: 1 } }, { [rarity]: cards }).bonus) hits++;
      near(hits / N, bonus / all, 0.045);
    }
  }
});
