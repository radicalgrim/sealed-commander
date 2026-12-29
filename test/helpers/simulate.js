import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { analyzeSet, cardKey } from '../../site/js/core.js';

const { sets } = JSON.parse(readFileSync(new URL('../../site/data/sets.json', import.meta.url)));
const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b} (±${tol})`);

// Split across three test files, which Node runs at the same time.
// Opens simulated packs card by card and compares with the calculated odds.
export const simulate = (part) => test(`pack odds agree with simulated packs (part ${part + 1} of 3)`, () => {
  let seed = 7;
  const rand = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  for (const set of sets.filter((_, i) => i % 3 === part)) {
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
