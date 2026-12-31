// Scryfall lookups: commander searches and card prices.
import { cardKey } from './core.js';

const PAUSE = 550; // Scryfall allows about two searches a second.
const cache = new Map();
let nextSlot = 0;

async function get(url) {
  const wait = nextSlot - Date.now();
  nextSlot = Math.max(Date.now(), nextSlot) + PAUSE;
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  let res;
  try {
    res = await fetch(url, { headers: { Accept: 'application/json' } });
  } catch {
    throw new Error("Scryfall couldn't be reached. Check your connection and try again.");
  }
  const body = await res.json().catch(() => ({}));
  if (res.status === 404) return { data: [], warnings: body.warnings };
  if (res.status === 429) throw new Error('Scryfall is asking for a short break. Try again in a minute.');
  if (!res.ok) throw new Error([body.details ?? `Scryfall returned an error (${res.status}).`, ...(body.warnings ?? [])].join(' '));
  return body;
}

// Searches the format's sets and returns the matching commanders' card keys.
export async function searchScryfall(query, codes) {
  if (cache.has(query)) return cache.get(query);
  const scope = `is:commander (${codes.map((c) => `e:${c}`).join(' or ')})`;
  let url = `https://api.scryfall.com/cards/search?unique=cards&q=${encodeURIComponent(`(${query}) ${scope}`)}`;
  const keys = new Set();
  const warnings = new Set();
  while (url) {
    const page = await get(url);
    for (const c of page.data) keys.add(cardKey(c.name));
    for (const w of page.warnings ?? []) warnings.add(w);
    url = page.has_more ? page.next_page : null;
  }
  const result = { keys, warnings: [...warnings] };
  cache.set(query, result);
  return result;
}

// The cheapest printing of a card within one set's Scryfall codes, at TCGplayer's market price.
export async function cheapestPrinting(name, codes) {
  const quote = name.includes('"') ? "'" : '"';
  const query = `!${quote}${name}${quote} game:paper (${codes.map((c) => `e:${c}`).join(' or ')})`;
  const { data } = await get(`https://api.scryfall.com/cards/search?unique=prints&q=${encodeURIComponent(query)}`);
  const priceOf = (c) => Math.min(...[c.prices.usd, c.prices.usd_foil, c.prices.usd_etched].filter(Boolean).map(Number));
  const best = data.reduce((a, c) => (!a || priceOf(c) < priceOf(a) ? c : a), null);
  if (!best) return { price: null, img: null, url: null };
  const price = priceOf(best);
  return { price: Number.isFinite(price) ? price : null, img: best.id, url: best.scryfall_uri };
}
