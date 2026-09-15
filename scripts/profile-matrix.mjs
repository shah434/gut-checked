// ============================================
// profile-matrix.mjs — the test the corpus run does NOT do: the same label
// judged against DIFFERENT people's rules.
//
//   node scripts/profile-matrix.mjs <photo-dir> <labels.json>
//
// The corpus run sends every photo from a profile-less user, so it measures
// EXTRACTION — what the app read off the picture. It cannot measure whether the
// answer was right, because there is nobody for it to be right FOR. This runs
// each label past a set of profiles and records the verdict each one got.
//
// Every run uses a FRESH phone: a new user per (label, profile) pair. That is
// deliberate and costs nothing — reusing a phone would mean the verdict cache,
// a stale pending_action, or a rule left over from the previous profile could
// decide the answer, and a wrong verdict would look like an extraction bug.
//
// Profiles are set by TYPED MESSAGES, not by writing the database, so the
// profile-setting path is exercised too — that path is where 5 of the day's 13
// bugs were (B1/B2/B4/B5/B7).
//
// Pacing: see corpus-run.mjs's header. Sustained load on one staging worker
// makes it shed requests; that is a harness limit, not a product bug, and the
// gaps here exist to stay under it.
// ============================================
import { readFile, readdir } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const [dir, labelsFile] = process.argv.slice(2);
if (!dir || !labelsFile) {
  console.error('usage: node scripts/profile-matrix.mjs <photo-dir> <labels.json>');
  process.exit(1);
}

const GAP_MS = Number(process.env.MATRIX_GAP_MS || 45000);
const SETUP_MS = Number(process.env.MATRIX_SETUP_MS || 14000);
const MAX_ATTEMPTS = Number(process.env.MATRIX_MAX_ATTEMPTS || 3);

// Each profile is the exact text a real person would type. "none" is the
// control: no rules at all, so any ❌ it produces is the app's own baseline.
const PROFILES = [
  { id: 'none',      setup: [] },
  { id: 'veg',       setup: ['Vegetarian'] },
  { id: 'vegan',     setup: ['Vegan'] },
  { id: 'jain',      setup: ['Jain'] },
  { id: 'peanut',    setup: ['I am allergic to peanuts'] },
  { id: 'treenut',   setup: ['I am allergic to tree nuts'] },
  { id: 'sesame',    setup: ['I am allergic to sesame'] },
];

const labels = JSON.parse(await readFile(labelsFile, 'utf8'));
const present = new Set(await readdir(dir));
let seq = 0;

console.log(`[matrix] ${labels.length} labels x ${PROFILES.length} profiles = ${labels.length * PROFILES.length} scans`);
console.log(`[matrix] gap=${GAP_MS}ms`);

for (const label of labels) {
  if (!present.has(label.file)) { console.log(`[matrix] MISSING ${label.file}`); continue; }
  for (const profile of PROFILES) {
    const phone = `1555${String(4000000 + seq++).padStart(7, '0')}`;
    for (const msg of profile.setup) {
      await run('node', ['scripts/send-msg.mjs', phone, msg]).catch(() => {});
      await sleep(SETUP_MS);
    }
    let ok = false;
    for (let a = 0; a < MAX_ATTEMPTS && !ok; a++) {
      try {
        const { stdout } = await run('node', ['scripts/send-photo.mjs', phone, `${dir}/${label.file}`], { timeout: 90000 });
        ok = /HTTP 200/.test(stdout);
      } catch { /* retried below */ }
      if (!ok) await sleep(GAP_MS);
    }
    console.log(`[matrix] ${ok ? 'ok ' : 'DEAD'} ${label.file} profile=${profile.id} phone=${phone} expect=${label.expect?.[profile.id] ?? '?'}`);
    await sleep(GAP_MS);
  }
}
console.log('[matrix] done');
