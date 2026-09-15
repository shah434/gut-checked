// ============================================
// corpus-analyse.mjs — turn a corpus run into the number the run exists for:
// how often an allergen line printed on a label reaches the tagging path.
//
//   node scripts/corpus-analyse.mjs <tail.log> <photo-dir>
//
// MATCHING, and why it is done this way. Two obvious keys both fail:
//
//   - by phone: the tail capture carries hashPhone() output, never the raw
//     number (src/utils.js, deliberate) — so there is nothing to match on.
//   - by position: `wrangler tail` DROPS events under load. A 103-photo run
//     with retries produced 152 attempts and 149 logged events. Three missing
//     events do not cost three rows, they shift every row after the first gap,
//     and nothing about the output looks wrong. That is the dangerous failure:
//     a plausible, fully-populated, completely mislabelled table.
//
// So rows are keyed on CONTENT: the test hook logs each image's base64 length
// (`[test-hook] inline_image bytes=N`), and base64 length is a function of file
// size, which is distinct for all 103 corpus photos (verified: 103 distinct
// values, zero collisions, and all 149 logged events matched a file exactly).
// Drops now cost exactly the rows they drop.
//
// If a future corpus ever does collide, this exits rather than guessing.
// ============================================
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

const [log, dir] = process.argv.slice(2);
if (!log || !dir) {
  console.error('usage: node scripts/corpus-analyse.mjs <tail.log> <photo-dir>');
  process.exit(1);
}

const files = (await readdir(dir)).filter((f) => f.endsWith('.jpg')).sort();
const byLength = new Map();
for (const f of files) {
  const { size } = await stat(join(dir, f));
  const b64 = 4 * Math.ceil(size / 3);
  if (byLength.has(b64)) {
    console.error(`FATAL: ${f} and ${byLength.get(b64)} have the same base64 length (${b64}).`);
    console.error('Content matching is not safe for this corpus. Fix before trusting any output.');
    process.exit(1);
  }
  byLength.set(b64, f);
}

const events = (await readFile(log, 'utf8')).split(/\n(?=\{\n)/).filter((c) => c.includes('"outcome"'));

const best = new Map();
let unmatched = 0;
for (const c of events) {
  const b = c.match(/inline_image bytes=(\d+)/);
  const file = b && byLength.get(Number(b[1]));
  if (!file) { unmatched++; continue; }
  const ident = c.match(/\[identify\] kind=(\w+) legible=(\w+) ingredients=(\d+)/);
  const rec = {
    ok: c.includes('"outcome": "ok"'),
    kind: ident?.[1] ?? '-',
    read: ident ? Number(ident[3]) : 0,
    tagged: Number(c.match(/\[tagging\] branch=\w+ ingredients=\d+ tagged=(\d+)/)?.[1] ?? 0),
    line: /advisory=yes/.test(c) || /vision_contains_field/.test(c) || /vision_advisory_field/.test(c),
  };
  if (!best.has(file) || (!best.get(file).ok && rec.ok)) best.set(file, rec);
}

let done = 0, dead = 0, panels = 0, withLine = 0;
const none = [], rich = [];
for (const f of files) {
  const r = best.get(f);
  if (!r || !r.ok) { dead++; continue; }
  done++;
  if (r.read === 0) continue;
  panels++;
  if (r.line) withLine++; else none.push(`${f}  ${r.kind} read=${r.read}`);
  if (r.tagged > 0) rich.push({ f, read: r.read, tagged: r.tagged });
}

if (unmatched) console.log(`note: ${unmatched} log events matched no corpus file (other traffic)\n`);
console.log(`photos                   ${files.length}`);
console.log(`scans completed          ${done}`);
console.log(`never completed          ${dead}`);
console.log(`readable ingredient list ${panels}`);
console.log(`allergen line captured   ${withLine}`);
console.log(`no allergen line         ${none.length}  <- CANDIDATES, not misses. Check each photo by eye.`);
console.log('\n-- no allergen line captured --');
for (const n of none) console.log('  ' + n);
console.log('\n-- labels with tagged ingredients (best profile-test candidates) --');
for (const r of rich.sort((a, b) => b.tagged - a.tagged).slice(0, 25)) {
  console.log(`  ${r.f.padEnd(16)} read=${String(r.read).padEnd(3)} tagged=${r.tagged}`);
}
