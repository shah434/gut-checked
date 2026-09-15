// ============================================
// matrix-analyse.mjs — read a profile-matrix run into a label x profile table
// of VERDICTS.
//
//   node scripts/matrix-analyse.mjs <tail.log> <matrix-stdout>
//
// MATCHING. The tail capture identifies users only by hashPhone() output
// (src/utils.js: first 8 hex of SHA-256, deliberate so raw numbers never reach
// a log). profile-matrix.mjs prints the raw phone it used for each
// (label, profile) pair, so the same hash is recomputed here and used as the
// key. Exact, and immune to both dropped events and retries -- unlike position,
// which silently mislabels every row after the first gap.
// ============================================
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const [log, out] = process.argv.slice(2);
if (!log || !out) {
  console.error('usage: node scripts/matrix-analyse.mjs <tail.log> <matrix-stdout>');
  process.exit(1);
}
const hashPhone = (p) => createHash('sha256').update(p).digest('hex').slice(0, 8);

const runs = (await readFile(out, 'utf8')).split('\n')
  .map((l) => l.match(/\[matrix\] (ok |DEAD) (\S+) profile=(\S+) phone=(\d+) expect=(\S*)/))
  .filter(Boolean)
  .map((m) => ({ alive: m[1] === 'ok ', file: m[2], profile: m[3], hash: hashPhone(m[4]), expect: m[5] }));

const events = (await readFile(log, 'utf8')).split(/\n(?=\{\n)/).filter((c) => c.includes('"outcome"'));

// The verdict is read from the engine's own perf line
//   [perf] sent=NNNNms TOTAL engine=new input=image verdict=safe cache=miss
// NOT from the user-facing copy. The first version of this script matched on
// "Better skip this" / "Fits your rules", and four of the seven profile columns
// came back empty: a user with no allergy rules gets a DISCLOSURE-mode reply
// ("Vegetarian." plus a notable-ingredients line) that carries no verdict
// headline at all. Reading the copy measures the wording; reading this field
// measures what the engine actually decided, which is the question.
const byHash = new Map();
for (const c of events) {
  const h = c.match(/to=([0-9a-f]{8})/)?.[1] || c.match(/phone=([0-9a-f]{8})/)?.[1];
  const v = c.match(/\bverdict=(\w+)/)?.[1];
  if (h && v) byHash.set(h, v);
}

const labels = [...new Set(runs.map((r) => r.file))];
const profiles = [...new Set(runs.map((r) => r.profile))];

console.log('label'.padEnd(17) + profiles.map((p) => p.padEnd(10)).join(''));
const flags = [];
for (const f of labels) {
  let row = f.padEnd(17);
  for (const p of profiles) {
    const r = runs.find((x) => x.file === f && x.profile === p);
    const got = r ? (r.alive ? (byHash.get(r.hash) ?? '?') : 'DEAD') : '-';
    row += (got === 'not_safe' ? 'NO' : got === 'safe' ? 'ok'
          : got === 'disclosure_only' ? 'disc' : got).padEnd(10);
    // '?' is the runner's placeholder for "no expectation stated", not an
    // expectation of the string "?". Without this guard every row with no
    // stated expectation was reported as a mismatch -- a table full of
    // alarming-looking findings that meant nothing.
    const stated = r?.expect && r.expect !== '?' && r.expect !== 'any';
    if (stated && got !== '?' && got !== 'DEAD' && got !== r.expect) {
      flags.push(`  MISMATCH ${f} ${p}: expected ${r.expect}, got ${got}`);
    }
  }
  console.log(row);
}
console.log('\nNO = "Better skip this"   ok = "Fits your rules"   ? = no verdict found in log');
if (flags.length) { console.log('\n-- against stated expectations --'); flags.forEach((l) => console.log(l)); }
else console.log('\nNo mismatches against the expectations that were stated up front.');
