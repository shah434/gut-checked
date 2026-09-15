// ============================================
// corpus-analyse.mjs — turn a corpus run into the number the run exists for:
// how often an allergen line printed on a label reaches the tagging path.
//
//   node scripts/corpus-analyse.mjs <tail.log> <runner-stdout> <photo-dir>
//
// MATCHING. The tail capture identifies users by hashPhone() output, never the
// raw number (src/utils.js — deliberate, and not worth weakening for a test),
// so results cannot be matched to photos by phone. They are matched
// POSITIONALLY instead: the runner is strictly sequential and each ATTEMPT
// produces exactly one request event, so the runner's own attempt log — which
// names the file per attempt — lines up with the log's events in order.
//
// This is why the runner prints a line per attempt rather than per photo. A
// parallel runner would break the mapping silently, which is the failure mode
// worth guarding: it would not error, it would just mislabel every row.
// ============================================
import { readFile, readdir } from 'node:fs/promises';

const [log, runnerOut, dir] = process.argv.slice(2);
if (!log || !runnerOut || !dir) {
  console.error('usage: node scripts/corpus-analyse.mjs <tail.log> <runner-stdout> <photo-dir>');
  process.exit(1);
}

const files = (await readdir(dir)).filter((f) => f.endsWith('.jpg')).sort();

// One entry per ATTEMPT, in order. GAVE_UP is a summary line, not an attempt.
const attempts = (await readFile(runnerOut, 'utf8'))
  .split('\n')
  .map((l) => l.match(/\[corpus\] (ok|RETRY|SEND_FAIL) (\S+)/))
  .filter(Boolean)
  .map((m) => ({ result: m[1], file: m[2] }));

const events = (await readFile(log, 'utf8'))
  .split(/\n(?=\{\n)/)
  .filter((c) => c.includes('"outcome"'));

if (events.length !== attempts.length) {
  console.error(`WARNING: ${attempts.length} attempts but ${events.length} log events.`);
  console.error('Positional matching is unreliable — treat everything below as suspect.');
}

const best = new Map(); // file -> result of its successful attempt
for (let i = 0; i < Math.min(attempts.length, events.length); i++) {
  const { file } = attempts[i];
  const c = events[i];
  const ok = c.includes('"outcome": "ok"');
  if (!ok && best.has(file)) continue;
  const ident = c.match(/\[identify\] kind=(\w+) legible=(\w+) ingredients=(\d+)/);
  const rec = {
    ok,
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
