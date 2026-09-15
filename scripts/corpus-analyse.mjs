// ============================================
// corpus-analyse.mjs — turn a corpus run's `wrangler tail` capture into the
// one number the run exists to produce: how often an allergen line printed on
// a label actually reaches the tagging path.
//
//   npx wrangler tail --env staging --format json > corpus.log &
//   node scripts/corpus-run.mjs <photo-dir> 0 103
//   node scripts/corpus-analyse.mjs corpus.log <photo-dir>
//
// Reads results POSITIONALLY: the runner sends one photo at a time and waits,
// so the Nth request event in the log is the Nth photo in sorted order. That
// holds only while the runner stays sequential — if it is ever parallelised,
// this mapping silently mislabels every row.
//
// Retries complicate that: a retried photo produces MORE than one event. Rows
// are therefore matched by the phone number the runner prints, which encodes
// the photo index, rather than by position alone.
// ============================================
import { readFile, readdir } from 'node:fs/promises';

const [log, dir] = process.argv.slice(2);
if (!log || !dir) {
  console.error('usage: node scripts/corpus-analyse.mjs <tail.log> <photo-dir>');
  process.exit(1);
}

const files = (await readdir(dir)).filter((f) => f.endsWith('.jpg')).sort();
const raw = await readFile(log, 'utf8');
const chunks = raw.split(/\n(?=\{\n)/).filter((c) => c.includes('"outcome"'));

// phone 1555<300000 + index*10 + attempt> — recover the photo index from it.
const rows = new Map(); // index -> best result seen
for (const c of chunks) {
  const phoneM = c.match(/as (1555\d{7})|"from":"?(1555\d{7})/);
  const idxM = c.match(/1555(\d{7})/);
  if (!idxM) continue;
  const n = Number(idxM[1]);
  if (n < 300000) continue;
  const index = Math.floor((n - 300000) / 10);
  const ok = c.includes('"outcome": "ok"');
  const ident = c.match(/\[identify\] kind=(\w+) legible=(\w+) ingredients=(\d+)/);
  const rec = {
    ok,
    kind: ident?.[1] ?? '-',
    read: ident ? Number(ident[3]) : 0,
    advisory: /advisory=yes/.test(c),
    contains: /vision_contains_field/.test(c),
    advField: /vision_advisory_field/.test(c),
  };
  // keep the successful attempt if there was one
  if (!rows.has(index) || (!rows.get(index).ok && rec.ok)) rows.set(index, rec);
}

let done = 0, dead = 0, panels = 0, withLine = 0;
const none = [];
for (let i = 0; i < files.length; i++) {
  const r = rows.get(i);
  if (!r || !r.ok) { dead++; continue; }
  done++;
  if (r.read === 0) continue;
  panels++;
  if (r.advisory || r.contains || r.advField) withLine++;
  else none.push(`${files[i]}  ${r.kind} read=${r.read}`);
}

console.log(`photos                     ${files.length}`);
console.log(`scans that completed       ${done}`);
console.log(`never completed            ${dead}   <- excluded; see MEMORY staging-load note`);
console.log(`with a readable list       ${panels}`);
console.log(`allergen line captured     ${withLine}`);
console.log(`no allergen line           ${none.length}   <- CANDIDATES, not misses: check each photo by eye`);
console.log('');
for (const n of none) console.log('  ' + n);
