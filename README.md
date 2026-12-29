# Sealed Commander

Picks the best prize pack for a Sealed Commander card pool, and ranks commanders by EDHREC popularity.

## Use it

    npm start        # then open http://localhost:4173

There is nothing to install beyond Node. On **Your data**, import:

- **Your pool** from Moxfield: a CSV, or a plain `1 Card Name` list.
- **EDHREC set exports**, one per set. Keep the date in the file name (`2026-12-28-star-trek.csv`), since the recency score uses it.

Files are kept in the browser's local storage. They are never uploaded, and git ignores `.csv` and `.txt` files here.

## Add a set

Add a line to `sets.config.json`, then run `npm run data`. `related` lists companion sets, such as Commander precons, whose commanders can be shown but aren't in play boosters.

## How the numbers work

- **New cards per pack:** the chance of each play booster card you don't own appearing in a pack, added up. Odds come from MTGJSON. Cards match by name across all sets, and basic lands are ignored.
- **Weighted score:** the same sum, multiplied by your points for each rarity.
- **Recency boost:** `decks × (1 + 2.5 × e^(−days ÷ 60))`, counting days from prerelease (a week before release).

## Files

- `site/` is the whole website. `site/js/core.js` has the logic, `site/js/app.js` the pages.
- `scripts/build-data.mjs` builds `site/data/sets.json`. Add `-- --cached` to reuse earlier downloads.
- `npm test` checks the logic, including the odds against simulated packs.
