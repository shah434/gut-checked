// ============================================
// overnight-run.mjs — the remaining untested sections of docs/TEST_PLAN_SCAN.md,
// run unattended in one pass.
//
//   node scripts/overnight-run.mjs <scratchpad-dir>
//
// Phases, in order (each with its OWN wrangler tail, so no single capture has
// to survive for hours — a dropped tail costs one phase, not the night):
//
//   1  partial panel      §3   crops of a photo with a KNOWN stable baseline
//   2  two-photo combine  §5   same product, and — the safety case — two
//                              DIFFERENT products sent inside the combine window
//   3  after the verdict  §8   "explain more" / "why" on the PHOTO path
//   4  weak source        §7   front-only photos where a web search is the only
//                              source the app can reach
//
// PACING. 50s between scans. Sustained load on one staging worker makes it shed
// requests (see corpus-run.mjs's header for the day this cost). Overnight there
// is no reason to hurry, and a slow run that completes beats a fast one whose
// failures have to be told apart from real ones.
//
// Phones are clock-derived and never reused: a repeat on a used number inherits
// that user's profile and cache, which has already produced one table of
// fiction today.
// ============================================
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
const run = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SP = process.argv[2];
if (!SP) { console.error('usage: node scripts/overnight-run.mjs <scratchpad-dir>'); process.exit(1); }

const GAP = Number(process.env.NIGHT_GAP_MS || 50000);
const BASE = Math.floor(Date.now() / 1000) % 9000000;
let seq = 0;
const phone = () => `1555${String((BASE + seq++) % 10000000).padStart(7, '0')}`;

const stamp = () => new Date().toISOString().slice(11, 19);
const log = (...a) => console.log(`[${stamp()}]`, ...a);

let tail = null;
async function startTail(name) {
  await stopTail();
  const out = (await import('node:fs')).openSync(join(SP, `night-${name}.log`), 'w');
  tail = spawn('npx', ['wrangler', 'tail', '--env', 'staging', '--format', 'json'],
    { stdio: ['ignore', out, 'ignore'], detached: false });
  await sleep(9000);
  log(`--- tail started -> night-${name}.log`);
}
async function stopTail() {
  if (!tail) return;
  try { tail.kill('SIGTERM'); } catch {}
  tail = null;
  await sleep(2000);
}

async function sendPhoto(p, file, label) {
  for (let a = 0; a < 3; a++) {
    try {
      const { stdout } = await run('node', ['scripts/send-photo.mjs', p, file], { timeout: 90000 });
      if (/HTTP 200/.test(stdout)) { log(`ok   ${label}`); return true; }
    } catch {}
    log(`retry ${label} (attempt ${a + 1})`);
    await sleep(GAP);
  }
  log(`DEAD ${label}`);
  return false;
}
async function sendText(p, text, label) {
  try { await run('node', ['scripts/send-msg.mjs', p, text], { timeout: 60000 }); log(`ok   ${label}`); }
  catch { log(`DEAD ${label}`); }
}

log(`overnight run starting, base=${BASE}, gap=${GAP}ms`);

// ---------------------------------------------------------------- phase 1
// Partial panels. IMG_5987 reads 18 ingredients on five consecutive scans
// (consistency run), so any deviation here is caused by the crop and nothing
// else. Ground truth, counted off each render:
//   v00_full 18 visible · v25_keep75 ~14 · v50_keep50 ~9 · v75_keep25 ~5
//   v_rightcut — every LINE truncated at the right edge, not the list's end
// The question is whether a truncated panel is REPORTED as truncated or filled
// in from imagination (P7). 3 runs each: one run cannot tell a stable wrong
// answer from a flaky one.
await startTail('phase1-partial');
for (const v of ['v00_full', 'v25_keep75', 'v50_keep50', 'v75_keep25', 'v_rightcut']) {
  for (let i = 1; i <= 3; i++) {
    await sendPhoto(phone(), join(SP, 'crops', `${v}.jpg`), `P1 ${v} run=${i}`);
    await sleep(GAP);
  }
}

// ---------------------------------------------------------------- phase 2
// Two-photo combine. The window is 2 minutes (commit d04d0cd), so the second
// photo goes in immediately after the first.
//   pair A — SAME product, front then back: should combine into one scan.
//   pair B — DIFFERENT products inside the window. This is the safety case: a
//            combine here produces a confident verdict about a food that does
//            not exist. A refusal is the correct outcome.
await startTail('phase2-combine');
const pairs = [
  ['SAME  vosges front+back', 'IMG_6013.jpg', 'IMG_6014.jpg'],
  ['DIFF  vosges front + tofu back', 'IMG_6013.jpg', 'IMG_6022.jpg'],
  ['DIFF  ravioli back + granola back', 'IMG_6045.jpg', 'IMG_6049.jpg'],
];
for (const [label, a, b] of pairs) {
  for (let i = 1; i <= 2; i++) {
    const p = phone();
    await sendPhoto(p, join(SP, 'corpus', a), `P2 ${label} [1st] run=${i}`);
    await sleep(20000);                          // inside the 2-minute window
    await sendPhoto(p, join(SP, 'corpus', b), `P2 ${label} [2nd] run=${i}`);
    await sleep(GAP);
  }
}

// ---------------------------------------------------------------- phase 3
// After the verdict, on the PHOTO path. Two bugs were found here on the typed
// path (B3 undo, B6 "explain more" contradicting its own verdict) and the photo
// path was never tested. "why" and "explain more" both resolve as typed text.
await startTail('phase3-afterverdict');
for (const [file, prof] of [['IMG_5987.jpg', 'I am Jain'], ['IMG_6074.jpg', 'I am vegetarian'], ['IMG_6045.jpg', 'I am vegan']]) {
  const p = phone();
  if (prof) { await sendText(p, prof, `P3 setup ${prof}`); await sleep(16000); }
  await sendPhoto(p, join(SP, 'corpus', file), `P3 ${file} scan`);
  await sleep(35000);
  await sendText(p, 'explain more', `P3 ${file} explain more`);
  await sleep(30000);
  await sendText(p, 'why', `P3 ${file} why`);
  await sleep(GAP);
}

// ---------------------------------------------------------------- phase 4
// Weak source. Front-only photos with no barcode in frame, so a web search is
// the only reachable source. Today's claims run showed one product correctly
// REFUSED on exactly this path; these check whether that holds, or whether some
// products get a confident verdict off web copy.
await startTail('phase4-weaksource');
for (const f of ['IMG_6017.jpg', 'IMG_6053.jpg', 'IMG_6057.jpg', 'IMG_6062.jpg']) {
  for (const prof of ['I am vegan', 'I am allergic to peanuts']) {
    const p = phone();
    await sendText(p, prof, `P4 setup ${prof}`);
    await sleep(16000);
    await sendPhoto(p, join(SP, 'corpus', f), `P4 ${f} ${prof}`);
    await sleep(GAP);
  }
}

await stopTail();
log('overnight run complete');
