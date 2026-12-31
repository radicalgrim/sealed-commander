# Sealed Commander

Picks the best prize pack for a Sealed Commander card pool, opens seeded boosters as an alternative prize, and ranks commanders by EDHREC popularity.

## Use it

    npm start        # then open http://localhost:4173

There is nothing to install beyond Node. The home page explains the format; its text is in `site/index.html`. Opening any other page for the first time walks you through setup: import your pool from Moxfield (a CSV, or a plain `1 Card Name` list), then confirm which sets are legal in your game. You can skip the pool and still use every page, but cards you own will be counted as new until you import it. Change either later in **Game options**. Your pool stays in your browser's local storage and is never uploaded.

Sets found in your pool are legal by default, going by the edition listed for each card. If a file has no editions, a set needs 10% of its cards in the pool. Sets you tick or untick yourself stay that way.

## Update EDHREC data for everyone

Upload EDHREC set exports to the `edhrec/` folder on GitHub. The site republishes in about a minute. See `edhrec/README.md`. Apart from that folder, git ignores `.csv` and `.txt` files here, so a card pool can't be committed by accident.

## Add a set

Game options lists every set, but only the ones in `sets.config.json` have pack data. A legal set without it is left out of prize packs, seeded boosters and commanders.

Add a line to `sets.config.json`, then run `npm run data`. `related` lists companion sets, such as Commander precons, whose commanders can be shown but aren't in play boosters.

## How the numbers work

- **New cards per pack:** the chance of each play booster card you don't own appearing in a pack, added up. Odds come from MTGJSON. Cards match by name across all sets, and basic lands are ignored.
- **Seeded booster:** three slots, each giving a card you don't own from your legal sets.

  | Slot | Common | Uncommon | Rare | Mythic |
  |---|---|---|---|---|
  | Common | 95% | 4% | 0.9% | 0.1% |
  | Uncommon | | 90% | 9% | 1% |
  | Rare | | | 85% | 15% |

  - Within a rarity, cards are weighted by their chance of being in a play booster, so bonus cards aren't over- or under-represented. With random sets, this favors sets you need more from.
  - If you own every card of the rolled rarity, the slot falls back to its usual rarity. If you own all of those too, it's a miss.
  - Any card over $5 can be rerolled. The price is TCGplayer's market price, from Scryfall, for the cheapest printing from the card's set or its companion sets.
  - Pulled cards count as owned and stay on the To buy list until they're in a pool you import.
- **Recency boost:** `decks × (1 + 2.5 × e^(−days ÷ 60))`, counting days from prerelease (a week before release).

## Files

- `site/` is the whole website. `site/js/core.js` has the logic, `site/js/app.js` the pages.
- `scripts/build-edhrec.mjs` turns `edhrec/` into `site/data/edhrec.json`.
- `scripts/build-data.mjs` builds `site/data/sets.json`. Add `-- --cached` to reuse earlier downloads.
- `npm test` checks the logic, including the odds against simulated packs.
