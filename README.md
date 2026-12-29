# Sealed Commander

Picks the best prize pack for a Sealed Commander card pool, and ranks commanders by EDHREC popularity.

## Use it

    npm start        # then open http://localhost:4173

There is nothing to install beyond Node. On **Your data**, import your pool from Moxfield: a CSV, or a plain `1 Card Name` list. It stays in your browser's local storage and is never uploaded.

## Update EDHREC data for everyone

Upload EDHREC set exports to the `edhrec/` folder on GitHub. The site republishes in about a minute. See `edhrec/README.md`. Apart from that folder, git ignores `.csv` and `.txt` files here, so a card pool can't be committed by accident.

## Add a set

Add a line to `sets.config.json`, then run `npm run data`. `related` lists companion sets, such as Commander precons, whose commanders can be shown but aren't in play boosters.

## How the numbers work

- **New cards per pack:** the chance of each play booster card you don't own appearing in a pack, added up. Odds come from MTGJSON. Cards match by name across all sets, and basic lands are ignored.
- **Recency boost:** `decks × (1 + 2.5 × e^(−days ÷ 60))`, counting days from prerelease (a week before release).

## Files

- `site/` is the whole website. `site/js/core.js` has the logic, `site/js/app.js` the pages.
- `scripts/build-edhrec.mjs` turns `edhrec/` into `site/data/edhrec.json`.
- `scripts/build-data.mjs` builds `site/data/sets.json`. Add `-- --cached` to reuse earlier downloads.
- `npm test` checks the logic, including the odds against simulated packs.
