// ============================================
// consistency-run.mjs — scan the SAME photo N times and compare the reads.
//
//   node scripts/consistency-run.mjs <photo-dir> <file.jpg[,file2.jpg]> [runs]
//
// §4 of docs/TEST_PLAN_SCAN.md, open and unmeasured since 2026-08-19. Now also
// the evidence base for P7's proposed fix: "read it twice and compare" only
// works if two reads of a GOOD photo agree. If they already disagree, that fix
// is dead before it is built, and this is the run that says so.
//
// Fresh phone per scan, from a clock-derived base: a repeat on the same phone
// would be served from the verdict cache and report perfect consistency that
// isn't real. (Learned the hard way — a matrix re-run reusing phone numbers
// inherited the previous run's profiles and produced a table of fiction.)
//
// Needs LOG_EXTRACTION=true on the target env to capture the ingredient lists.
// ============================================
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const [dir, filesArg, runsArg] = process.argv.slice(2);
if (!dir || !filesArg) {
  console.error('usage: node scripts/consistency-run.mjs <photo-dir> <a.jpg,b.jpg> [runs]');
  process.exit(1);
}
const files = filesArg.split(',');
const RUNS = Number(runsArg || 5);
const GAP_MS = Number(process.env.GAP_MS || 45000);
const BASE = Number(process.env.CONSISTENCY_BASE || (Math.floor(Date.now() / 1000) % 9000000));

console.log(`[consistency] ${files.length} photos x ${RUNS} runs, gap=${GAP_MS}ms, base=${BASE}`);
let seq = 0;
for (const f of files) {
  for (let i = 0; i < RUNS; i++) {
    const phone = `1555${String((BASE + seq++) % 10000000).padStart(7, '0')}`;
    let ok = false;
    for (let a = 0; a < 3 && !ok; a++) {
      try {
        const { stdout } = await run('node', ['scripts/send-photo.mjs', phone, `${dir}/${f}`], { timeout: 90000 });
        ok = /HTTP 200/.test(stdout);
      } catch { /* retried */ }
      if (!ok) await sleep(GAP_MS);
    }
    console.log(`[consistency] ${ok ? 'ok ' : 'DEAD'} ${f} run=${i + 1} phone=${phone}`);
    await sleep(GAP_MS);
  }
}
console.log('[consistency] done');
