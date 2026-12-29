// Combines the EDHREC exports in edhrec/ into site/data/edhrec.json, which every visitor loads.
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { isEdhrecCsv, newestImports, parseEdhrec } from '../site/js/core.js';

const at = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const { sets } = JSON.parse(await readFile(at('site/data/sets.json'), 'utf8'));
// A bad upload is reported on the GitHub run but doesn't stop the site from publishing.
const skip = (file, why) => console.log(`${process.env.GITHUB_ACTIONS ? '::warning::' : 'Warning: '}edhrec/${file} was skipped. ${why}`);

const found = [];
for (const file of (await readdir(at('edhrec'))).filter((f) => f.toLowerCase().endsWith('.csv')).sort()) {
  try {
    const text = await readFile(at(`edhrec/${file}`), 'utf8');
    if (!isEdhrecCsv(text)) skip(file, 'It is not an EDHREC set export.');
    else if (!/\d{4}-\d{2}-\d{2}/.test(file)) skip(file, 'Its name needs a date, like 2026-12-28-star-trek.csv.');
    else found.push(parseEdhrec(text, sets, file));
  } catch (e) {
    skip(file, e.message);
  }
}
const shared = newestImports(found);
await writeFile(at('site/data/edhrec.json'), JSON.stringify(shared));
console.log(`Shared EDHREC data: ${Object.values(shared).map((i) => `${i.set} ${i.date}`).join(', ') || 'none'}`);
