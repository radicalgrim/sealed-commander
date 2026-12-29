import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { analyzeSet, cardKey, listCommanders, packChances, parseEdhrec, parsePool, popularity } from '../site/js/core.js';

const { sets } = JSON.parse(readFileSync(new URL('../site/data/sets.json', import.meta.url)));
const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b} (±${tol})`);

test('card names match across accents and two-part cards', () => {
  assert.equal(cardKey('Óin the Brave'), cardKey('Oin the Brave'));
  assert.equal(cardKey('Diviner of Victory // Unwind History'), cardKey('Diviner of Victory'));
});

test('pool: plain list, with and without set details', () => {
  assert.deepEqual(parsePool('1 Borg Cube\r\n2x Forest\n1 Sear (ECL) 154 *F*\n\nSideboard\n0 Nope'), ['Borg Cube', 'Forest', 'Sear']);
  assert.deepEqual(parsePool('1 Dr. Leonard "Bones" McCoy\n1 Smaug, the Great Calamity'), ['Dr. Leonard "Bones" McCoy', 'Smaug, the Great Calamity']);
});

test('pool: Moxfield collection CSV', () => {
  const csv = '"Count","Tradelist Count","Name","Edition"\n"1","0","Smaug, the Great Calamity","hob"\n"0","0","Unowned","hob"\n"2","0","Sear","ecl"';
  assert.deepEqual(parsePool(csv), ['Smaug, the Great Calamity', 'Sear']);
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
  assert.equal(popularity.monthly(2400, 3000), 100);
});

// Opens simulated packs card by card and compares with the calculated odds.
test('pack odds agree with simulated packs in every set', () => {
  let seed = 7;
  const rand = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  for (const set of sets) {
    const b = set.boosters.play;
    const owned = new Set(set.cards.filter((_, i) => i % 3 === 0).map((c) => cardKey(c.name)));
    const total = b.configs.reduce((a, [w]) => a + w, 0);
    const N = 20000;
    let fresh = 0;
    let rares = 0;
    for (let n = 0; n < N; n++) {
      let x = rand() * total;
      const contents = b.configs.find(([w]) => (x -= w) < 0)[1];
      const got = new Set();
      for (const [s, k] of contents) {
        const sheet = b.sheets[s];
        const left = new Map(sheet.cards);
        let pool = sheet.total;
        for (let d = 0; d < k; d++) {
          let y = rand() * pool;
          for (const [i, w] of left) if ((y -= w) < 0) { got.add(i); left.delete(i); pool -= w; break; }
        }
      }
      const news = [...got].filter((i) => !owned.has(cardKey(set.cards[i].name)));
      fresh += news.length;
      if (news.some((i) => ['rare', 'mythic'].includes(set.cards[i].rarity))) rares++;
    }
    const r = analyzeSet(set, owned);
    near(r.newCards, fresh / N, 0.05);
    near(r.rareChance, rares / N, 0.012);
  }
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
