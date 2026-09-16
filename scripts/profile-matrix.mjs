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
const ONLY = (process.env.MATRIX_PROFILES || '').split(',').filter(Boolean);
const ALL_PROFILES = [
  { id: 'none',      setup: [] },
  // SENTENCES, not bare words. Run 1 used the bare words the picker itself
  // offers ("Vegetarian", "Vegan", "Jain") and all three were REJECTED with
  // "I can only check ingredients from a real label" -- the diet was never set,
  // so all three columns silently measured the same default-vegetarian user
  // (B11, TEST_PLAN_SCAN.md). Do not "simplify" these back to bare words until
  // B11 is fixed; the test would keep passing and keep measuring nothing.
  { id: 'veg',       setup: ['I am vegetarian'] },
  { id: 'vegan',     setup: ['I am vegan'] },
  { id: 'jain',      setup: ['I am Jain'] },
  { id: 'peanut',    setup: ['I am allergic to peanuts'] },
  { id: 'treenut',   setup: ['I am allergic to tree nuts'] },
  { id: 'sesame',    setup: ['I am allergic to sesame'] },
  // The rest of what the app actually supports. Testing stopped at
  // peanut/treenut/sesame for a while because those were the categories the
  // day's bugs happened to land in — but watchlist.js carries eleven allergy
  // categories and prompts.js five diets, and a category with no test is a
  // category with no evidence. dairy and egg matter most of the three ways:
  // they are the commonest real allergies, they overlap the vegan diet, and
  // B12 (plant-based analogues tagged as dairy) sits directly on top of them.
  { id: 'dairy',     setup: ['I am allergic to milk'] },
  { id: 'egg',       setup: ['I am allergic to eggs'] },
  { id: 'gluten',    setup: ['I am allergic to gluten'] },
  { id: 'soy',       setup: ['I am allergic to soy'] },
  { id: 'shellfish', setup: ['I am allergic to shellfish'] },
  { id: 'sulfites',  setup: ['I am allergic to sulfites'] },
  { id: 'eggetarian',   setup: ['I am eggetarian'] },
  // Swaminarayan removed 2026-09-16 at the owner's direction — allergies are
  // where the testing effort goes. The overlay still exists in the app; it is
  // simply not in the default sweep. Add it back with MATRIX_PROFILES if it
  // ever needs covering.
];

// MATRIX_PROFILES lets a re-run cover just the columns that need redoing --
// the diet columns after B11, without re-scanning the allergy ones that were
// already valid. Fewer scans is not a nicety here: sustained load on one
// staging worker is what makes scans die (see corpus-run.mjs's header).
const PROFILES = ONLY.length ? ALL_PROFILES.filter((p) => ONLY.includes(p.id)) : ALL_PROFILES;

const labels = JSON.parse(await readFile(labelsFile, 'utf8'));
const present = new Set(await readdir(dir));
// PHONE BASE, derived from the clock so two runs can never share a number.
// Run 2 restarted numbering at the same base as run 1, so every user inherited
// the PROFILE the earlier run had given that number -- a "vegan" user came back
// with "you flagged a tree nut allergy" and a ❌ on a certified-vegan box. The
// table looked like a finding and was contamination. A fresh phone per pair is
// only a fresh user if the number has never been used.
const BASE = Number(process.env.MATRIX_BASE || (Math.floor(Date.now() / 1000) % 9000000));
let seq = 0;

console.log(`[matrix] ${labels.length} labels x ${PROFILES.length} profiles = ${labels.length * PROFILES.length} scans`);
console.log(`[matrix] gap=${GAP_MS}ms base=${BASE}  (phones 1555${BASE}...)`);

for (const label of labels) {
  if (!present.has(label.file)) { console.log(`[matrix] MISSING ${label.file}`); continue; }
  for (const profile of PROFILES) {
    const phone = `1555${String((BASE + seq++) % 10000000).padStart(7, '0')}`;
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
